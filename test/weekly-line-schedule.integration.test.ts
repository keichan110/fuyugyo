import {
  createExecutionContext,
  createMessageBatch,
  env,
  getQueueResult,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import {
  enqueueWeeklyLineSchedule,
  WEEKLY_SCHEDULE_PREPARE_QUEUE,
  WEEKLY_SCHEDULE_SEND_QUEUE,
} from '../src/features/line-webhook/weekly-schedule/api';
import app from '../src/index';
import { createDb } from '../src/server/db/client';
import { instructors, shiftAssignments, shifts, shiftTypes, users } from '../src/server/db/schema';
import { DEAD_LETTER_QUEUE, QUEUE_MESSAGE_TYPES } from '../src/server/dead-letter';
import wranglerConfig from '../wrangler.toml?raw';

const { captureException } = vi.hoisted(() => {
  vi.resetModules();
  return { captureException: vi.fn() };
});

vi.mock('@sentry/cloudflare', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/cloudflare')>()),
  captureException,
}));

const db = createDb(env.DB);
/** 予定時刻は JST 12/17（木）19:23、実際の実行はその2分後 */
const SCHEDULED = Date.parse('2026-12-17T10:23:00Z');
const NOW = new Date('2026-12-17T10:25:00Z');
const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const LIFF_URL = 'https://liff.line.me/1234567890-AbcdEfgh';
const PUSH_URL = 'https://api.line.me/v2/bot/message/push';
const QUOTA_URL = 'https://api.line.me/v2/bot/message/quota';
const CONSUMPTION_URL = `${QUOTA_URL}/consumption`;
const WORKER_ENV = {
  ...env,
  LINE_MESSAGING_CHANNEL_ACCESS_TOKEN: 'test-token',
  LINE_LIFF_URL: LIFF_URL,
};

const fetchMock = vi.fn<typeof fetch>();
const consoleError = vi.fn<typeof console.error>();
/** 宛先ごとの送信依頼の登録。実際のキューには入れず、登録内容だけを記録する */
const sendBatch = vi.fn();

const pushSchema = z.object({
  to: z.string(),
  messages: z.tuple([
    z.object({ type: z.literal('text'), text: z.string() }),
    z.object({
      altText: z.string(),
      contents: z.object({ type: z.literal('carousel'), contents: z.array(z.unknown()) }),
    }),
    z.object({ altText: z.string(), contents: z.unknown() }),
  ]),
});
const sendRequestsSchema = z.array(
  z.object({
    body: z.strictObject({
      type: z.literal(QUEUE_MESSAGE_TYPES.weeklyScheduleSend),
      userId: z.string(),
      scheduledTime: z.number(),
    }),
  }),
);

/** 配信枠の応答を決め、Push には指定の応答を順に返す。 */
function mockLine({
  quota = { type: 'limited', value: 200 },
  totalUsage = 0,
  push = [],
}: {
  quota?: { type: 'none' } | { type: 'limited'; value: number };
  totalUsage?: number;
  push?: Response[];
} = {}) {
  const responses = [...push];
  fetchMock.mockImplementation(async (input) => {
    if (String(input) === QUOTA_URL) return Response.json(quota);
    if (String(input) === CONSUMPTION_URL) return Response.json({ totalUsage });
    return responses.shift() ?? Response.json({});
  });
}

/** 送信した Push の宛先、本文、再送キーを返す。 */
function sentPushes() {
  return fetchMock.mock.calls
    .filter(([input]) => String(input) === PUSH_URL)
    .map(([, init]) => ({
      retryKey: new Headers(init?.headers).get('X-Line-Retry-Key'),
      ...pushSchema.parse(JSON.parse(String(init?.body))),
    }));
}

/** 登録された送信依頼を、`sendBatch` の呼び出しごとに返す。 */
function queuedBatches() {
  return sendBatch.mock.calls.map(([requests]) =>
    sendRequestsSchema.parse(requests).map(({ body }) => body),
  );
}

/** Worker のキューハンドラに依頼を渡し、ack などの結果を返す。 */
async function deliver(queueName: string, bodies: unknown[], workerEnv = WORKER_ENV) {
  const batch = createMessageBatch(
    queueName,
    bodies.map((body, index) => ({ id: `m${index}`, timestamp: new Date(), attempts: 1, body })),
  );
  const ctx = createExecutionContext();
  await app.queue(batch, workerEnv, ctx);
  await waitOnExecutionContext(ctx);
  return getQueueResult(batch, ctx);
}

const prepare = (scheduledTime = SCHEDULED, workerEnv = WORKER_ENV) =>
  deliver(WEEKLY_SCHEDULE_PREPARE_QUEUE, [{ scheduledTime }], workerEnv);
const send = (userId: string, scheduledTime = SCHEDULED, workerEnv = WORKER_ENV) =>
  deliver(WEEKLY_SCHEDULE_SEND_QUEUE, [{ userId, scheduledTime }], workerEnv);

/** 通知された失敗の種別と件数を返す。 */
function capturedFailures() {
  return captureException.mock.calls.map(([, context]) => ({
    kind: context.tags.failureKind,
    counts: context.extra,
  }));
}

/** インストラクターと、紐付くユーザー（null なら作らない）を作成する。 */
async function seedMember(
  id: string,
  user: { isActive?: boolean; role?: string } | null = {},
): Promise<void> {
  await db.insert(instructors).values({ id: `i-${id}`, lastName: '週次', firstName: id });
  if (!user) return;
  await db.insert(users).values({
    id: `u-${id}`,
    lineUserId: `U-${id}`,
    displayName: id,
    instructorId: `i-${id}`,
    ...user,
  });
}

/** 担当者を割り当てた勤務枠を作成する。 */
async function seedShift(
  date: string,
  memberIds: string[],
  {
    status = 'PUBLISHED',
    departmentCode = 'ski',
  }: { status?: 'DRAFT' | 'PUBLISHED'; departmentCode?: 'ski' | 'snowboard' } = {},
): Promise<void> {
  const id = crypto.randomUUID();
  await db
    .insert(shifts)
    .values({ id, date: new Date(`${date}T00:00:00Z`), departmentCode, shiftTypeId: 't', status });
  for (const memberId of memberIds) {
    await db.insert(shiftAssignments).values({ shiftId: id, instructorId: `i-${memberId}` });
  }
}

beforeEach(async () => {
  await db.delete(shiftAssignments);
  await db.delete(shifts);
  await db.delete(shiftTypes);
  await db.delete(users);
  await db.delete(instructors);
  await db.insert(shiftTypes).values({ id: 't', name: '一般レッスン' });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  fetchMock.mockReset();
  sendBatch.mockReset();
  captureException.mockReset();
  consoleError.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(env.WEEKLY_SCHEDULE_SEND_QUEUE, 'sendBatch').mockImplementation(sendBatch);
  vi.spyOn(console, 'error').mockImplementation(consoleError);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('キューの設定', () => {
  it('3つのキューを再試行なしにし、準備と送信は1件ずつ処理して失敗専用キューへ移す', () => {
    const consumers = wranglerConfig
      .split('[[queues.consumers]]')
      .slice(1)
      .map((block) => block.split('\n[observability]')[0] ?? '');
    const find = (name: string) =>
      consumers.find((block) => block.includes(`\nqueue = "${name}"\n`));

    expect(consumers).toHaveLength(3);
    for (const name of [WEEKLY_SCHEDULE_PREPARE_QUEUE, WEEKLY_SCHEDULE_SEND_QUEUE]) {
      expect(find(name)).toContain('max_batch_size = 1');
      expect(find(name)).toContain('max_retries = 0');
      expect(find(name)).toContain(`dead_letter_queue = "${DEAD_LETTER_QUEUE}"`);
    }
    expect(find(DEAD_LETTER_QUEUE)).toContain('max_retries = 0');
    expect(find(DEAD_LETTER_QUEUE)).not.toContain('dead_letter_queue');
  });
});

describe('週末からの勤務予定の準備依頼', () => {
  it('予定時刻だけを1件登録し、LINE API は呼ばない', async () => {
    const queueSend = vi
      .spyOn(env.WEEKLY_SCHEDULE_PREPARE_QUEUE, 'send')
      .mockImplementation(vi.fn());

    expect(
      await enqueueWeeklyLineSchedule(env.WEEKLY_SCHEDULE_PREPARE_QUEUE, new Date(SCHEDULED)),
    ).toBe(true);

    expect(queueSend).toHaveBeenCalledExactlyOnceWith({
      type: QUEUE_MESSAGE_TYPES.weeklySchedulePrepare,
      scheduledTime: SCHEDULED,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('登録に失敗したら通知して false を返す', async () => {
    vi.spyOn(env.WEEKLY_SCHEDULE_PREPARE_QUEUE, 'send').mockRejectedValue(new Error('boom'));

    expect(
      await enqueueWeeklyLineSchedule(env.WEEKLY_SCHEDULE_PREPARE_QUEUE, new Date(SCHEDULED)),
    ).toBe(false);

    expect(capturedFailures()).toEqual([{ kind: 'enqueue_failed', counts: { requestCount: 1 } }]);
  });
});

describe('週末からの勤務予定の宛先選定', () => {
  it('期間内に公開済み勤務がある有効な本人だけを、ID と予定時刻で登録する', async () => {
    for (const id of ['a', 'b', 'draft', 'outside']) await seedMember(id);
    await seedMember('inactive', { isActive: false });
    await seedMember('unknown', { role: 'GUEST' });
    await seedMember('unlinked', null);
    await seedShift('2026-12-19', ['a', 'inactive', 'unknown', 'unlinked']);
    await seedShift('2026-12-19', ['a'], { departmentCode: 'snowboard' });
    await seedShift('2026-12-24', ['b']);
    await seedShift('2026-12-18', ['draft'], { status: 'DRAFT' });
    await seedShift('2026-12-17', ['outside']);
    await seedShift('2026-12-25', ['outside']);
    mockLine();

    const result = await prepare();

    expect(result.explicitAcks).toEqual(['m0']);
    const [batch = []] = queuedBatches();
    expect(batch.sort((left, right) => left.userId.localeCompare(right.userId))).toEqual([
      { type: QUEUE_MESSAGE_TYPES.weeklyScheduleSend, userId: 'u-a', scheduledTime: SCHEDULED },
      { type: QUEUE_MESSAGE_TYPES.weeklyScheduleSend, userId: 'u-b', scheduledTime: SCHEDULED },
    ]);
    // 準備では配信枠の2本だけを呼び、送信はしない
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(captureException).not.toHaveBeenCalled();
  });

  it('100件を超える宛先は分割し、途中で失敗したら登録できた件数と残りを通知する', async () => {
    const ids = Array.from({ length: 201 }, (_, index) => `m${index}`);
    for (const id of ids) await seedMember(id);
    await seedShift('2026-12-19', ids.slice(0, 90));
    await seedShift('2026-12-20', ids.slice(90, 180));
    await seedShift('2026-12-21', ids.slice(180));
    mockLine({ quota: { type: 'none' } });
    sendBatch.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('boom'));

    const result = await prepare();

    expect(result.explicitAcks).toEqual(['m0']);
    // 2回目で失敗したら、3回目は登録しない
    expect(queuedBatches().map((batch) => batch.length)).toEqual([100, 100]);
    expect(capturedFailures()).toEqual([
      { kind: 'enqueue_failed', counts: { targetCount: 201, queuedCount: 100, failedCount: 101 } },
    ]);
  });

  it.each([
    [
      '残り枠が対象人数より少ない',
      { quota: { type: 'limited', value: 10 }, totalUsage: 9 },
      { kind: 'quota_insufficient', counts: { targetCount: 2, remaining: 1 } },
    ],
    ['残り枠が対象人数と同じ', { quota: { type: 'limited', value: 11 }, totalUsage: 9 }, null],
    ['上限なし', { quota: { type: 'none' }, totalUsage: 100000 }, null],
  ] as const)('%s 場合の登録と通知', async (_name, line, failure) => {
    await seedMember('a');
    await seedMember('b');
    await seedShift('2026-12-19', ['a', 'b']);
    mockLine(line);

    await prepare();

    expect(queuedBatches().flat()).toHaveLength(failure ? 0 : 2);
    expect(capturedFailures()).toEqual(failure ? [failure] : []);
  });

  it.each([QUOTA_URL, CONSUMPTION_URL])('%s を取得できない場合は登録しない', async (failedUrl) => {
    await seedMember('a');
    await seedShift('2026-12-19', ['a']);
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === failedUrl) return new Response(null, { status: 500 });
      return Response.json({ type: 'none', totalUsage: 0 });
    });

    await prepare();

    expect(sendBatch).not.toHaveBeenCalled();
    expect(capturedFailures()).toEqual([{ kind: 'quota_unavailable', counts: { targetCount: 1 } }]);
  });

  it.each([
    ['公開枠がない', 'DRAFT'],
    ['対象者がいない', 'PUBLISHED'],
  ] as const)('%s 場合は LINE API を呼ばず何も通知しない', async (_name, status) => {
    await seedMember('a', status === 'DRAFT' ? {} : null);
    await seedShift('2026-12-19', ['a'], { status });

    await prepare(SCHEDULED, { ...WORKER_ENV, LINE_MESSAGING_CHANNEL_ACCESS_TOKEN: '' });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(sendBatch).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  });

  it('対象者がいてトークンがなければ、LINE API を呼ばず通知する', async () => {
    await seedMember('a');
    await seedShift('2026-12-19', ['a']);

    await prepare(SCHEDULED, { ...WORKER_ENV, LINE_MESSAGING_CHANNEL_ACCESS_TOKEN: '' });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(capturedFailures()).toEqual([{ kind: 'not_configured', counts: { targetCount: 1 } }]);
  });
});

describe('週末からの勤務予定の送信', () => {
  it('本人へ3吹き出しを個人別に送る', async () => {
    await seedMember('a');
    await seedMember('b');
    await seedShift('2026-12-19', ['a']);
    await seedShift('2026-12-19', ['a'], { departmentCode: 'snowboard' });
    await seedShift('2026-12-20', ['a']);
    await seedShift('2026-12-24', ['b']);
    mockLine();

    const result = await send('u-a');
    await send('u-b');

    expect(result.explicitAcks).toEqual(['m0']);
    const pushes = sentPushes();
    expect(pushes.map(({ to }) => to)).toEqual(['U-a', 'U-b']);
    const [intro, cards, guide] = pushes[0]?.messages ?? [];
    expect(intro?.text).toBe(
      '【週末からの勤務予定】\nあなたの勤務予定があるため、お知らせします。',
    );
    expect(cards?.contents.contents).toHaveLength(7);
    expect(cards?.altText).toContain('週末からの勤務予定（12/18（金）〜12/24（木））');
    expect(guide?.altText).toBe('週末からの勤務予定：あなたの勤務は12/19（土）・12/20（日）');
    expect(pushes[1]?.messages[2].altText).toBe('週末からの勤務予定：あなたの勤務は12/24（木）');
    const sentGuide = JSON.stringify(guide);
    expect(sentGuide).toContain('12/17（木）19:25時点の予定です。');
    expect(sentGuide).toContain('最新の予定を見る');
    expect(sentGuide).toContain('2026-12-18');
    // 本人の名前だけを太字にする
    const bold = (name: string) => `{"type":"span","text":"${name}","weight":"bold"}`;
    expect(JSON.stringify(cards)).toContain(bold('週次 a'));
    expect(JSON.stringify(cards)).not.toContain(bold('週次 b'));
    // 送信では配信枠を確認しない
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(captureException).not.toHaveBeenCalled();
  });

  it('LIFF URL がなければボタンを付けずに送る', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await seedMember('a');
    await seedShift('2026-12-19', ['a']);
    mockLine();

    await send('u-a', SCHEDULED, { ...WORKER_ENV, LINE_LIFF_URL: '' });

    expect(sentPushes()).toHaveLength(1);
    expect(JSON.stringify(sentPushes())).not.toContain('"button"');
  });

  it('重複した依頼には同じ再送キーを使い、ユーザーと週が違えば変える。受理済みは成功にする', async () => {
    await seedMember('a');
    await seedMember('b');
    await seedShift('2026-12-19', ['a', 'b']);
    await seedShift('2026-12-26', ['a']);
    mockLine({
      push: [
        Response.json({}),
        Response.json(
          { message: 'accepted' },
          { status: 409, headers: { 'x-line-accepted-request-id': 'request-id' } },
        ),
      ],
    });

    await send('u-a');
    await send('u-a');
    await send('u-b');
    const nextWeek = Date.parse('2026-12-24T10:23:00Z');
    vi.setSystemTime(nextWeek);
    await send('u-a', nextWeek);

    const keys = sentPushes().map(({ retryKey }) => retryKey ?? '');
    expect(keys).toHaveLength(4);
    expect(keys[1]).toBe(keys[0]);
    expect(new Set(keys).size).toBe(3);
    for (const key of keys) {
      expect(z.uuid().safeParse(key).success).toBe(true);
    }
    expect(captureException).not.toHaveBeenCalled();
  });

  it.each([
    ['無効化', () => db.update(users).set({ isActive: false })],
    ['未知のロール', () => db.update(users).set({ role: 'GUEST' })],
    ['LINE ID なし', () => db.update(users).set({ lineUserId: '' })],
    ['紐付け解除', () => db.update(users).set({ instructorId: null })],
    ['公開の取り消し', () => db.update(shifts).set({ status: 'DRAFT' })],
    ['割り当ての解除', () => db.delete(shiftAssignments)],
    ['ユーザーの削除', () => db.delete(users)],
  ])('準備後の%sは送らずに終える', async (_name, change) => {
    await seedMember('a');
    await seedShift('2026-12-19', ['a']);
    mockLine();
    await change();

    const result = await send('u-a');

    expect(result.explicitAcks).toEqual(['m0']);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  });

  it.each([
    [new Response(null, { status: 500 }), 'http_500'],
    [new Response(null, { status: 409 }), 'http_409'],
  ])('送信の失敗は理由と件数だけを通知し、再送せず ack する（%#）', async (response, reason) => {
    await seedMember('a');
    await seedShift('2026-12-19', ['a']);
    mockLine({ push: [response] });

    const result = await send('u-a');

    expect(result.explicitAcks).toEqual(['m0']);
    expect(sentPushes()).toHaveLength(1);
    expect(captureException.mock.calls).toEqual([
      [
        new Error('Operation failed: line.weekly-schedule (push_failed)'),
        {
          tags: { endpoint: 'line.weekly-schedule', failureKind: 'push_failed' },
          extra: { targetCount: 1, failedCount: 1, [reason]: 1 },
        },
      ],
    ]);
  });

  it.each([
    ['network_error', false],
    ['timeout', true],
  ])('応答を得られない送信は %s として通知する', async (reason, aborted) => {
    await seedMember('a');
    await seedShift('2026-12-19', ['a']);
    if (aborted) vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    fetchMock.mockRejectedValue(new Error('failed'));

    await send('u-a');

    expect(capturedFailures()).toEqual([
      { kind: 'push_failed', counts: { targetCount: 1, failedCount: 1, [reason]: 1 } },
    ]);
  });

  it('配信枠の応答の形式が違う場合は登録しない', async () => {
    await seedMember('a');
    await seedShift('2026-12-19', ['a']);
    fetchMock.mockImplementation(async () => Response.json({ type: 'unknown' }));

    await prepare();

    expect(sendBatch).not.toHaveBeenCalled();
    expect(capturedFailures()).toEqual([{ kind: 'quota_unavailable', counts: { targetCount: 1 } }]);
  });

  it('トークンがなければ送らずに通知する', async () => {
    await seedMember('a');
    await seedShift('2026-12-19', ['a']);

    await send('u-a', SCHEDULED, { ...WORKER_ENV, LINE_MESSAGING_CHANNEL_ACCESS_TOKEN: '' });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(capturedFailures()).toEqual([{ kind: 'not_configured', counts: { targetCount: 1 } }]);
  });
});

describe('依頼の期限と異常', () => {
  beforeEach(async () => {
    await seedMember('a');
    await seedShift('2026-12-19', ['a']);
    mockLine();
  });

  it('予定時刻からちょうど2時間の依頼は準備も送信もする', async () => {
    vi.setSystemTime(SCHEDULED + TWO_HOURS_MS);

    await prepare();
    await send('u-a');

    expect(queuedBatches().flat()).toHaveLength(1);
    expect(sentPushes()).toHaveLength(1);
    expect(captureException).not.toHaveBeenCalled();
  });

  it('2時間を過ぎた依頼は処理せず、件数を通知して ack する', async () => {
    vi.setSystemTime(SCHEDULED + TWO_HOURS_MS + 1);

    const prepared = await prepare();
    const sent = await send('u-a');

    expect([prepared.explicitAcks, sent.explicitAcks]).toEqual([['m0'], ['m0']]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sendBatch).not.toHaveBeenCalled();
    expect(capturedFailures()).toEqual([
      { kind: 'expired', counts: { messageCount: 1 } },
      { kind: 'expired', counts: { messageCount: 1 } },
    ]);
  });

  it.each([WEEKLY_SCHEDULE_PREPARE_QUEUE, WEEKLY_SCHEDULE_SEND_QUEUE])(
    '%s の形式が違う依頼は処理せず通知する',
    async (queueName) => {
      const result = await deliver(queueName, [{ userId: 'u-a' }]);

      expect(result.explicitAcks).toEqual(['m0']);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(capturedFailures()).toEqual([
        { kind: 'invalid_message', counts: { messageCount: 1 } },
      ]);
    },
  );

  it.each([
    ['prepare_failed', () => prepare()],
    ['send_failed', () => send('u-a')],
  ])('予期しない例外は本文を含めず %s として通知し、ack する', async (kind, run) => {
    vi.spyOn(env.DB, 'prepare').mockImplementation(() => {
      throw new Error('secret parameter');
    });

    const result = await run();

    expect(result.explicitAcks).toEqual(['m0']);
    expect(capturedFailures()).toEqual([{ kind, counts: { messageCount: 1 } }]);
    expect(JSON.stringify(consoleError.mock.calls)).toContain(kind);
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('secret');
  });
});

describe('失敗専用キューと未知のキュー', () => {
  const { weeklySchedulePrepare, weeklyScheduleSend } = QUEUE_MESSAGE_TYPES;
  /** 種別ごとの通知として期待する引数 */
  const deadLetter = (messageType: string, messageCount: number) => [
    new Error(`Operation failed: queue.dead-letter (${messageType})`),
    {
      tags: { endpoint: 'queue.dead-letter', failureKind: 'dead_letter', messageType },
      extra: { messageCount },
      fingerprint: ['queue-dead-letter', messageType],
    },
  ];

  it('混在する依頼を種別ごとに1件ずつ件数付きで通知し、すべて破棄する', async () => {
    const result = await deliver(DEAD_LETTER_QUEUE, [
      { type: weeklySchedulePrepare, scheduledTime: SCHEDULED },
      { type: weeklyScheduleSend, userId: 'secret-a', scheduledTime: SCHEDULED },
      { type: weeklyScheduleSend, userId: 'secret-b', scheduledTime: SCHEDULED },
      { userId: 'secret-c', scheduledTime: SCHEDULED },
      { type: 'secret-type' },
      'secret-text',
      null,
    ]);

    expect(result.ackAll).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(captureException.mock.calls).toEqual([
      deadLetter(weeklySchedulePrepare, 1),
      deadLetter(weeklyScheduleSend, 2),
      deadLetter('unknown', 4),
    ]);
    expect(JSON.stringify(captureException.mock.calls)).not.toContain('secret');
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('secret');
  });

  it('処理先のないキューは、件数だけを通知して破棄する', async () => {
    const result = await deliver('secret-queue', [{ userId: 'secret-a' }, {}]);

    expect(result.ackAll).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(captureException).toHaveBeenCalledExactlyOnceWith(
      new Error('Operation failed: queue.router (unknown_queue)'),
      {
        tags: { endpoint: 'queue.router', failureKind: 'unknown_queue' },
        extra: { messageCount: 2 },
      },
    );
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain('secret');
  });
});
