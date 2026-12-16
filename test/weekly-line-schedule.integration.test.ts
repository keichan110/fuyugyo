import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { runWeeklyLineSchedule } from '../src/features/line-webhook/weekly-schedule/api';
import { createDb } from '../src/server/db/client';
import { instructors, shiftAssignments, shifts, shiftTypes, users } from '../src/server/db/schema';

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
const SCHEDULED = new Date('2026-12-17T10:23:00Z');
const NOW = new Date('2026-12-17T10:25:00Z');
const LIFF_URL = 'https://liff.line.me/1234567890-AbcdEfgh';
const CONFIG = { accessToken: 'test-token', liffUrl: LIFF_URL };
const PUSH_URL = 'https://api.line.me/v2/bot/message/push';
const QUOTA_URL = 'https://api.line.me/v2/bot/message/quota';
const CONSUMPTION_URL = `${QUOTA_URL}/consumption`;

const fetchMock = vi.fn<typeof fetch>();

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
  captureException.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('週末からの勤務予定の LINE 配信', () => {
  it('期間内に公開済み勤務がある有効な本人へ、3吹き出しを個人別に送る', async () => {
    for (const id of ['a', 'b', 'draft', 'outside']) await seedMember(id);
    await seedMember('inactive', { isActive: false });
    await seedMember('unknown', { role: 'GUEST' });
    await seedMember('unlinked', null);
    await seedShift('2026-12-19', ['a', 'inactive', 'unknown', 'unlinked']);
    await seedShift('2026-12-19', ['a'], { departmentCode: 'snowboard' });
    await seedShift('2026-12-20', ['a']);
    await seedShift('2026-12-24', ['b']);
    await seedShift('2026-12-18', ['draft'], { status: 'DRAFT' });
    await seedShift('2026-12-17', ['outside']);
    await seedShift('2026-12-25', ['outside']);
    mockLine();

    expect(await runWeeklyLineSchedule(db, SCHEDULED, CONFIG)).toBe(true);

    const pushes = sentPushes().sort((left, right) => left.to.localeCompare(right.to));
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
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(captureException).not.toHaveBeenCalled();
  });

  it('再実行では同じ再送キーを使い、ユーザーと週が違えば変える。受理済みは成功にする', async () => {
    await seedMember('a');
    await seedMember('b');
    await seedShift('2026-12-19', ['a', 'b']);
    await seedShift('2026-12-26', ['a']);
    mockLine();
    await runWeeklyLineSchedule(db, SCHEDULED, CONFIG);
    const accepted = () =>
      Response.json(
        { message: 'accepted' },
        { status: 409, headers: { 'x-line-accepted-request-id': 'request-id' } },
      );
    mockLine({ push: [accepted(), accepted()] });

    expect(await runWeeklyLineSchedule(db, SCHEDULED, CONFIG)).toBe(true);
    await runWeeklyLineSchedule(db, new Date('2026-12-24T10:23:00Z'), CONFIG);

    const keys = sentPushes().map(({ retryKey }) => retryKey ?? '');
    expect(keys).toHaveLength(5);
    expect(keys.slice(2, 4)).toEqual(keys.slice(0, 2));
    expect(new Set(keys).size).toBe(3);
    for (const key of keys) {
      expect(z.uuid().safeParse(key).success).toBe(true);
    }
    expect(captureException).not.toHaveBeenCalled();
  });

  it('個別の送信が失敗しても残りへ送り、理由と件数だけを通知する', async () => {
    for (const id of ['a', 'b', 'c']) await seedMember(id);
    await seedShift('2026-12-19', ['a', 'b', 'c']);
    mockLine({
      push: [new Response(null, { status: 500 }), new Response(null, { status: 409 })],
    });

    expect(await runWeeklyLineSchedule(db, SCHEDULED, CONFIG)).toBe(false);

    expect(sentPushes()).toHaveLength(3);
    expect(captureException.mock.calls).toEqual([
      [
        new Error('Operation failed: line.weekly-schedule (push_failed)'),
        {
          tags: { endpoint: 'line.weekly-schedule', failureKind: 'push_failed' },
          extra: { targetCount: 3, failedCount: 2, http_500: 1, http_409: 1 },
        },
      ],
    ]);
  });

  it('配信枠が対象人数より少ない場合は誰にも送らない', async () => {
    await seedMember('a');
    await seedMember('b');
    await seedShift('2026-12-19', ['a', 'b']);
    mockLine({ quota: { type: 'limited', value: 10 }, totalUsage: 9 });

    expect(await runWeeklyLineSchedule(db, SCHEDULED, CONFIG)).toBe(false);

    expect(sentPushes()).toEqual([]);
    expect(captureException).toHaveBeenCalledExactlyOnceWith(
      new Error('Operation failed: line.weekly-schedule (quota_insufficient)'),
      expect.anything(),
    );
  });

  it.each([QUOTA_URL, CONSUMPTION_URL])('%s を取得できない場合は送らない', async (failedUrl) => {
    await seedMember('a');
    await seedShift('2026-12-19', ['a']);
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === failedUrl) return new Response(null, { status: 500 });
      return Response.json({ type: 'none', totalUsage: 0 });
    });

    expect(await runWeeklyLineSchedule(db, SCHEDULED, CONFIG)).toBe(false);

    expect(sentPushes()).toEqual([]);
    expect(captureException).toHaveBeenCalledExactlyOnceWith(
      new Error('Operation failed: line.weekly-schedule (quota_unavailable)'),
      expect.anything(),
    );
  });

  it.each([
    ['上限なし', { quota: { type: 'none' }, totalUsage: 100000 }],
    ['残り枠が対象人数と同じ', { quota: { type: 'limited', value: 10 }, totalUsage: 9 }],
  ] as const)('%s なら送る。LIFF URL がなければボタンを付けない', async (_name, line) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await seedMember('a');
    await seedShift('2026-12-19', ['a']);
    mockLine(line);

    expect(await runWeeklyLineSchedule(db, SCHEDULED, { ...CONFIG, liffUrl: undefined })).toBe(
      true,
    );

    expect(sentPushes()).toHaveLength(1);
    expect(JSON.stringify(sentPushes())).not.toContain('"button"');
  });

  it.each([
    ['公開枠がない', 'DRAFT'],
    ['対象者がいない', 'PUBLISHED'],
  ] as const)('%s 場合は LINE API を呼ばず成功にする', async (_name, status) => {
    await seedMember('a', status === 'DRAFT' ? {} : null);
    await seedShift('2026-12-19', ['a'], { status });

    expect(await runWeeklyLineSchedule(db, SCHEDULED, { ...CONFIG, accessToken: undefined })).toBe(
      true,
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  });

  it('対象者がいてトークンがなければ、LINE API を呼ばず失敗にする', async () => {
    await seedMember('a');
    await seedShift('2026-12-19', ['a']);

    expect(await runWeeklyLineSchedule(db, SCHEDULED, { ...CONFIG, accessToken: undefined })).toBe(
      false,
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(captureException).toHaveBeenCalledExactlyOnceWith(
      new Error('Operation failed: line.weekly-schedule (not_configured)'),
      expect.anything(),
    );
  });
});
