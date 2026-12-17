import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WEATHER_POINT_ID } from '../src/features/weather/schema';
import app from '../src/index';
import { createDb } from '../src/server/db/client';
import {
  notifications,
  users,
  weatherFetchLogs,
  weatherFetchState,
  weatherPoints,
} from '../src/server/db/schema';
import { runScheduledJob, SCHEDULED_JOBS, selectDueJobs } from '../src/server/scheduler';

const { captureException, captureCheckIn } = vi.hoisted(() => {
  vi.resetModules();
  return { captureException: vi.fn(), captureCheckIn: vi.fn(() => 'check-in-id') };
});

vi.mock('@sentry/cloudflare', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@sentry/cloudflare')>()),
  captureException,
  captureCheckIn,
}));

// ハンドラ経由で複数ジョブの分離を確かめるため、対象の選択だけ差し替えられるようにする。
vi.mock('../src/server/scheduler', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server/scheduler')>();
  return { ...actual, selectDueJobs: vi.fn(actual.selectDueJobs) };
});

afterEach(async () => {
  const db = createDb(env.DB);
  await db.delete(weatherFetchLogs);
  await db.delete(weatherFetchState);
  await db.delete(weatherPoints);
  await db.delete(notifications);
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const HOUR_MS = 60 * 60 * 1000;
const CONTEXT = { weeklySchedulePrepareQueue: env.WEEKLY_SCHEDULE_PREPARE_QUEUE };
/** JST 2026-11-11 00:23 の予定時刻 */
const JST_MIDNIGHT = Date.parse('2026-11-11T00:23:00+09:00');
const JOB = SCHEDULED_JOBS['weather-fetch'];
const REMINDER_JOB = SCHEDULED_JOBS['availability-request-reminders'];
const TOMORROW_JOB = SCHEDULED_JOBS['shift-tomorrow'];
const RETENTION_JOB = SCHEDULED_JOBS['notification-retention'];

/** cron 式の時フィールド（`a-b/s`・`a,b,c`・`*`）を時の一覧に展開する */
function expandHours(field: string): number[] {
  const hours = new Set<number>();
  for (const part of field.split(',')) {
    const [range = '', step = '1'] = part.split('/');
    const [from = '0', to = '23'] = range === '*' ? [] : range.split('-');
    const last = range.includes('-') ? Number(to) : range === '*' ? 23 : Number(from);
    for (let h = Number(from); h <= last; h += Number(step)) hours.add(h);
  }
  return [...hours].sort((a, b) => a - b);
}

describe('selectDueJobs', () => {
  it('毎時23分のトリガーのうち、JST 1・4・7・10・13・16・19・22時だけ天気ジョブを選ぶ', () => {
    const selected = Array.from({ length: 24 }, (_, i) => i).filter((hour) =>
      selectDueJobs(JST_MIDNIGHT + hour * HOUR_MS).some(({ jobId }) => jobId === 'weather-fetch'),
    );
    expect(selected).toEqual([1, 4, 7, 10, 13, 16, 19, 22]);
  });

  it('JST 0時台（UTC 15:23）だけ回答依頼の催促ジョブを選ぶ', () => {
    const selected = Array.from({ length: 24 }, (_, i) => i).filter((hour) =>
      selectDueJobs(JST_MIDNIGHT + hour * HOUR_MS).some(
        ({ jobId }) => jobId === 'availability-request-reminders',
      ),
    );
    expect(selected).toEqual([0]);
    expect(REMINDER_JOB.sentrySchedule).toBe('23 15 * * *');
  });

  it('JST 0時台（UTC 15:23）だけ翌日の勤務予定ジョブを選び、催促と同じ時刻に両方を選ぶ', () => {
    const selected = Array.from({ length: 24 }, (_, i) => i).filter((hour) =>
      selectDueJobs(JST_MIDNIGHT + hour * HOUR_MS).some(({ jobId }) => jobId === 'shift-tomorrow'),
    );
    expect(selected).toEqual([0]);
    expect(TOMORROW_JOB.sentrySchedule).toBe('23 15 * * *');
    expect(selectDueJobs(JST_MIDNIGHT).map((job) => job.jobId)).toEqual([
      'availability-request-reminders',
      'shift-tomorrow',
    ]);
  });

  it('JST 3時台（UTC 18:23）だけ通知の削除ジョブを選ぶ', () => {
    const selected = Array.from({ length: 24 }, (_, i) => i).filter((hour) =>
      selectDueJobs(JST_MIDNIGHT + hour * HOUR_MS).some(
        ({ jobId }) => jobId === 'notification-retention',
      ),
    );
    expect(selected).toEqual([3]);
    expect(RETENTION_JOB.sentrySchedule).toBe('23 18 * * *');
    // UTC 2026-11-10 18:23 = JST 2026-11-11 03:23。天気は JST 3時台では動かない
    expect(selectDueJobs(Date.parse('2026-11-10T18:23:00Z')).map((job) => job.jobId)).toEqual([
      'notification-retention',
    ]);
  });

  it('UTC の日付境界をまたいでも JST の時で判定する', () => {
    // UTC 2026-11-10 15:23 = JST 2026-11-11 00:23。催促と翌日通知のみで天気は動かさない
    expect(selectDueJobs(Date.parse('2026-11-10T15:23:00Z')).map((job) => job.jobId)).toEqual([
      'availability-request-reminders',
      'shift-tomorrow',
    ]);
    // UTC 2026-11-10 16:23 = JST 2026-11-11 01:23
    expect(selectDueJobs(Date.parse('2026-11-10T16:23:00Z')).map((job) => job.jobId)).toEqual([
      'weather-fetch',
    ]);
    // UTC 日付が変わる 00:23 は JST 9時、23:23 は JST 8時のため対象外
    expect(selectDueJobs(Date.parse('2026-11-11T00:23:00Z'))).toEqual([]);
    expect(selectDueJobs(Date.parse('2026-11-10T23:23:00Z'))).toEqual([]);
    // UTC 22:23 = JST 7時、UTC 01:23 = JST 10時
    expect(selectDueJobs(Date.parse('2026-11-10T22:23:00Z'))).toHaveLength(1);
    expect(selectDueJobs(Date.parse('2026-11-11T01:23:00Z'))).toHaveLength(1);
  });

  it('現在時刻ではなく予定時刻を実行依頼に載せる', () => {
    const scheduledTime = Date.parse('2026-11-10T16:23:00Z');
    expect(selectDueJobs(scheduledTime)).toEqual([{ jobId: 'weather-fetch', scheduledTime }]);
    const midnight = Date.parse('2026-11-10T15:23:00Z');
    expect(selectDueJobs(midnight)).toEqual([
      { jobId: 'availability-request-reminders', scheduledTime: midnight },
      { jobId: 'shift-tomorrow', scheduledTime: midnight },
    ]);
  });

  it('木曜の JST 19時台だけ週末からの勤務予定ジョブを選ぶ', () => {
    // JST 2026-12-13（日）0:23 から1週間分
    const sunday = Date.parse('2026-12-13T00:23:00+09:00');
    const selected = Array.from({ length: 24 * 7 }, (_, i) => sunday + i * HOUR_MS).filter((time) =>
      selectDueJobs(time).some(({ jobId }) => jobId === 'weekly-line-schedule'),
    );
    // UTC 2026-12-17（木）10:23 = JST 2026-12-17（木）19:23
    expect(selected).toEqual([Date.parse('2026-12-17T10:23:00Z')]);
    expect(SCHEDULED_JOBS['weekly-line-schedule'].sentrySchedule).toBe('23 10 * * 4');
  });

  it.each(Object.entries(SCHEDULED_JOBS))(
    'Sentry の UTC cron の時と曜日は JST の実行時刻を UTC に直した値と一致する（%s）',
    (_jobId, job) => {
      const [minute = '', hourField = '', day, month, weekday = ''] = job.sentrySchedule.split(' ');
      expect([minute, day, month]).toEqual(['23', '*', '*']);
      const utcHours = job.jstHours.map((hour) => (hour + 24 - 9) % 24).sort((a, b) => a - b);
      expect(expandHours(hourField)).toEqual(utcHours);
      // JST 9時より前は、UTC では前日の曜日になる
      const utcWeekdays = job.jstWeekdays?.flatMap((jstWeekday) =>
        job.jstHours.map((hour) => (hour < 9 ? (jstWeekday + 6) % 7 : jstWeekday)),
      );
      expect(weekday).toBe(utcWeekdays ? [...new Set(utcWeekdays)].sort().join(',') : '*');
    },
  );
});

describe('runScheduledJob', () => {
  const payload = { jobId: 'weather-fetch', scheduledTime: JST_MIDNIGHT + HOUR_MS } as const;

  it.each([
    [true, 'ok'],
    [false, 'error'],
  ])(
    '予定時刻から作った Date でジョブを呼び、結果 %s を %s として記録する',
    async (result, status) => {
      const run = vi.spyOn(JOB, 'run').mockResolvedValue(result);
      const db = createDb(env.DB);
      await runScheduledJob(db, payload, CONTEXT);
      expect(run).toHaveBeenCalledExactlyOnceWith(db, new Date(payload.scheduledTime), CONTEXT);
      expect(captureCheckIn).toHaveBeenNthCalledWith(
        1,
        { monitorSlug: 'weather-fetch', status: 'in_progress' },
        {
          schedule: { type: 'crontab', value: '23 1-23/3 * * *' },
          timezone: 'Etc/UTC',
          checkinMargin: 5,
          maxRuntime: 5,
          failureIssueThreshold: 1,
          recoveryThreshold: 1,
        },
      );
      expect(captureCheckIn).toHaveBeenNthCalledWith(2, {
        monitorSlug: 'weather-fetch',
        checkInId: 'check-in-id',
        status,
      });
      expect(captureCheckIn).toHaveBeenCalledTimes(2);
    },
  );

  it('ジョブが例外を投げたら error として記録したうえで送出する', async () => {
    const error = new Error('boom');
    vi.spyOn(JOB, 'run').mockRejectedValue(error);
    await expect(runScheduledJob(createDb(env.DB), payload, CONTEXT)).rejects.toBe(error);
    expect(captureCheckIn).toHaveBeenLastCalledWith({
      monitorSlug: 'weather-fetch',
      checkInId: 'check-in-id',
      status: 'error',
    });
  });

  it('Expires が予定時刻より後なら、同じ予定時刻の再実行は取得もログも増やさない', async () => {
    const db = createDb(env.DB);
    await db.insert(weatherPoints).values({
      id: WEATHER_POINT_ID,
      name: 'テスト地点',
      latitude: 36,
      longitude: 137,
      elevationM: 1500,
    });
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json(
          { properties: { timeseries: [] } },
          { headers: { Expires: new Date(payload.scheduledTime + HOUR_MS).toUTCString() } },
        ),
      );
    vi.stubGlobal('fetch', fetchFn);

    await runScheduledJob(db, payload, CONTEXT);
    await runScheduledJob(db, payload, CONTEXT);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const logs = await db.select().from(weatherFetchLogs);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.fetchedAt).toEqual(new Date(payload.scheduledTime));
    expect(captureCheckIn).toHaveBeenLastCalledWith({
      monitorSlug: 'weather-fetch',
      checkInId: 'check-in-id',
      status: 'ok',
    });
  });
});

describe('回答依頼の催促ジョブ', () => {
  it('予定時刻から作った Date で催促を実行し、成功として記録する', async () => {
    const run = vi.spyOn(REMINDER_JOB, 'run').mockResolvedValue(true);
    const db = createDb(env.DB);
    const scheduledTime = Date.parse('2026-11-10T15:23:00Z');
    await runScheduledJob(db, { jobId: 'availability-request-reminders', scheduledTime }, CONTEXT);
    expect(run).toHaveBeenCalledExactlyOnceWith(db, new Date(scheduledTime), CONTEXT);
    expect(captureCheckIn).toHaveBeenLastCalledWith({
      monitorSlug: 'availability-request-reminders',
      checkInId: 'check-in-id',
      status: 'ok',
    });
  });
});

describe('翌日の勤務予定ジョブ', () => {
  it('予定時刻から作った Date で実行し、Sentry Crons に開始と完了を記録する', async () => {
    const run = vi.spyOn(TOMORROW_JOB, 'run').mockResolvedValue(true);
    const db = createDb(env.DB);
    const scheduledTime = Date.parse('2026-11-10T15:23:00Z');
    await runScheduledJob(db, { jobId: 'shift-tomorrow', scheduledTime }, CONTEXT);
    expect(run).toHaveBeenCalledExactlyOnceWith(db, new Date(scheduledTime), CONTEXT);
    expect(captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: 'shift-tomorrow', status: 'in_progress' },
      expect.objectContaining({ schedule: { type: 'crontab', value: '23 15 * * *' } }),
    );
    expect(captureCheckIn).toHaveBeenLastCalledWith({
      monitorSlug: 'shift-tomorrow',
      checkInId: 'check-in-id',
      status: 'ok',
    });
  });

  it('ジョブが例外を投げたら error として記録して送出する', async () => {
    const error = new Error('boom');
    vi.spyOn(TOMORROW_JOB, 'run').mockRejectedValue(error);
    await expect(
      runScheduledJob(
        createDb(env.DB),
        {
          jobId: 'shift-tomorrow',
          scheduledTime: Date.parse('2026-11-10T15:23:00Z'),
        },
        CONTEXT,
      ),
    ).rejects.toBe(error);
    expect(captureCheckIn).toHaveBeenLastCalledWith({
      monitorSlug: 'shift-tomorrow',
      checkInId: 'check-in-id',
      status: 'error',
    });
  });
});

describe('通知の削除ジョブ', () => {
  it('予定時刻を基準に削除を実行し、結果を Sentry Crons に記録する', async () => {
    const db = createDb(env.DB);
    const scheduledTime = Date.parse('2026-11-10T18:23:00Z');
    const [user] = await db
      .insert(users)
      .values({ lineUserId: `line-${crypto.randomUUID()}`, displayName: '削除対象' })
      .returning();
    if (!user) throw new Error('ユーザー作成失敗');
    const boundary = scheduledTime - 90 * 24 * 60 * 60 * 1000;
    await db.insert(notifications).values([
      {
        userId: user.id,
        title: '期限切れ',
        body: '本文',
        eventKey: 'old',
        createdAt: new Date(boundary - 1000),
      },
      {
        userId: user.id,
        title: '境界',
        body: '本文',
        eventKey: 'edge',
        createdAt: new Date(boundary),
      },
    ]);

    await runScheduledJob(db, { jobId: 'notification-retention', scheduledTime }, CONTEXT);

    expect((await db.select().from(notifications)).map((row) => row.title)).toEqual(['境界']);
    expect(captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: 'notification-retention', status: 'in_progress' },
      expect.objectContaining({ schedule: { type: 'crontab', value: '23 18 * * *' } }),
    );
    expect(captureCheckIn).toHaveBeenLastCalledWith({
      monitorSlug: 'notification-retention',
      checkInId: 'check-in-id',
      status: 'ok',
    });
    await db.delete(users);
  });

  it('削除に失敗したら error として記録して送出する', async () => {
    const error = new Error('boom');
    vi.spyOn(RETENTION_JOB, 'run').mockRejectedValue(error);
    await expect(
      runScheduledJob(
        createDb(env.DB),
        {
          jobId: 'notification-retention',
          scheduledTime: Date.parse('2026-11-10T18:23:00Z'),
        },
        CONTEXT,
      ),
    ).rejects.toBe(error);
    expect(captureCheckIn).toHaveBeenLastCalledWith({
      monitorSlug: 'notification-retention',
      checkInId: 'check-in-id',
      status: 'error',
    });
  });
});

describe('scheduled ハンドラ', () => {
  it('1件の例外はジョブ ID とともに記録し、ほかのジョブの完了まで待つ', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const scheduledTime = JST_MIDNIGHT + HOUR_MS;
    vi.mocked(selectDueJobs).mockReturnValueOnce([
      { jobId: 'weather-fetch', scheduledTime },
      { jobId: 'weather-fetch', scheduledTime },
    ]);
    const error = new Error('boom');
    let finishSecond: (ok: boolean) => void = () => undefined;
    const run = vi
      .spyOn(JOB, 'run')
      .mockRejectedValueOnce(error)
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finishSecond = resolve;
          }),
      );

    const ctx = createExecutionContext();
    let settled = false;
    const handled = app
      .scheduled({ cron: '23 * * * *', scheduledTime, noRetry() {} }, env, ctx)
      .then(() => {
        settled = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 20));
    // 1件目が失敗しても 2件目は実行され、その完了まで待つ
    expect(run).toHaveBeenCalledTimes(2);
    expect(settled).toBe(false);

    finishSecond(true);
    await handled;
    await waitOnExecutionContext(ctx);

    expect(captureException).toHaveBeenCalledExactlyOnceWith(error, {
      tags: { jobId: 'weather-fetch' },
    });
    // 開始 2 件と、失敗・成功の完了 1 件ずつ
    expect(captureCheckIn).toHaveBeenCalledTimes(4);
    for (const status of ['error', 'ok']) {
      expect(captureCheckIn).toHaveBeenCalledWith({
        monitorSlug: 'weather-fetch',
        checkInId: 'check-in-id',
        status,
      });
    }
  });

  it('対象ジョブがない予定時刻では何も実行しない', async () => {
    const run = vi.spyOn(JOB, 'run');
    const reminders = vi.spyOn(REMINDER_JOB, 'run');
    const ctx = createExecutionContext();
    // JST 2時は天気も催促も対象外
    await app.scheduled(
      { cron: '23 * * * *', scheduledTime: JST_MIDNIGHT + 2 * HOUR_MS, noRetry() {} },
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(run).not.toHaveBeenCalled();
    expect(reminders).not.toHaveBeenCalled();
    expect(captureCheckIn).not.toHaveBeenCalled();
  });
});
