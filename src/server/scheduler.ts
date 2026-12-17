/**
 * 定期実行ジョブのスケジューラ。
 * Cron Trigger は毎時1本だけ起動し、どのジョブを動かすかは予定時刻の JST の曜日と時で決める。
 */

import type { Queue } from '@cloudflare/workers-types';
import { captureCheckIn } from '@sentry/cloudflare';

import { runAvailabilityReminders } from '@/features/availability-requests/reminders/api';
import { enqueueWeeklyLineSchedule } from '@/features/line-webhook/weekly-schedule/api';
import { deleteExpiredNotifications } from '@/features/notifications/api';
import { runShiftTomorrowNotifications } from '@/features/shifts/tomorrow-notifications/api';
import { JST_OFFSET_MS } from '@/lib/date';

import type { Database } from './db/client';
import { runWeatherFetch } from './weather-fetcher';

const JOB_IDS = [
  'weather-fetch',
  'availability-request-reminders',
  'shift-tomorrow',
  'notification-retention',
  'weekly-line-schedule',
] as const;

/** 定期実行ジョブの ID。Sentry Crons の monitor slug にも使う */
export type JobId = (typeof JOB_IDS)[number];

/** ジョブ本体が使う Worker の設定値 */
export interface JobContext {
  /** 週次の LINE 配信の準備依頼を登録するキュー */
  weeklySchedulePrepareQueue: Queue;
}

/** 定期実行ジョブの定義 */
interface ScheduledJob {
  /** 実行する JST の時（0〜23） */
  jstHours: readonly number[];
  /** 実行する JST の曜日（0 が日曜）。省略すると毎日 */
  jstWeekdays?: readonly number[];
  /** Sentry Crons に設定する UTC の cron 式。時と曜日の指定は `jstHours` と `jstWeekdays` を UTC に直した値と一致させる */
  sentrySchedule: string;
  /** ジョブ本体。`now` は予定時刻。失敗は false で返す */
  run: (db: Database, now: Date, context: JobContext) => Promise<boolean>;
}

/** ジョブ ID ごとの定義 */
export const SCHEDULED_JOBS: Record<JobId, ScheduledJob> = {
  'weather-fetch': {
    jstHours: [1, 4, 7, 10, 13, 16, 19, 22],
    sentrySchedule: '23 1-23/3 * * *',
    run: (db, now) => runWeatherFetch(db, { now, fetchFn: fetch }),
  },
  'availability-request-reminders': {
    // 日付が変わった直後（JST 0時台）に、その日の締切までの日数で催促を判定する
    jstHours: [0],
    sentrySchedule: '23 15 * * *',
    run: async (db, now) => {
      await runAvailabilityReminders(db, now);
      return true;
    },
  },
  'shift-tomorrow': {
    // 日付が変わった直後（JST 0時台）に、予定時刻の翌日の勤務予定を知らせる
    jstHours: [0],
    sentrySchedule: '23 15 * * *',
    run: async (db, now) => {
      await runShiftTomorrowNotifications(db, now);
      return true;
    },
  },
  'notification-retention': {
    // 利用の少ない JST 3時台に、毎日1回だけ保持期間を過ぎた通知を削除する
    jstHours: [3],
    sentrySchedule: '23 18 * * *',
    run: async (db, now) => {
      await deleteExpiredNotifications(db, now);
      return true;
    },
  },
  'weekly-line-schedule': {
    // 週末の勤務に備えられるよう、木曜の夕方に翌日からの予定を知らせる。
    // ここでは準備依頼の登録までを行い、対象者の選定と送信はキューの処理で行う
    jstHours: [19],
    jstWeekdays: [4],
    sentrySchedule: '23 10 * * 4',
    run: (_db, now, { weeklySchedulePrepareQueue }) =>
      enqueueWeeklyLineSchedule(weeklySchedulePrepareQueue, now),
  },
};

/** ジョブ1件分の実行依頼 */
export interface JobPayload {
  jobId: JobId;
  /** 予定時刻（エポックミリ秒） */
  scheduledTime: number;
}

/**
 * 予定時刻の JST の曜日と時に実行するジョブを選ぶ。
 * 実行の遅延に左右されないよう、現在時刻ではなく予定時刻で判定する。
 *
 * @param scheduledTime - Cron Trigger の予定時刻（エポックミリ秒）
 * @returns 対象ジョブの実行依頼。対象がなければ空配列
 */
export function selectDueJobs(scheduledTime: number): JobPayload[] {
  // UTC の各値が日本時間の値になるようにずらす
  const jst = new Date(scheduledTime + JST_OFFSET_MS);
  return JOB_IDS.filter((jobId) => {
    const { jstHours, jstWeekdays } = SCHEDULED_JOBS[jobId];
    return jstHours.includes(jst.getUTCHours()) && (jstWeekdays?.includes(jst.getUTCDay()) ?? true);
  }).map((jobId) => ({ jobId, scheduledTime }));
}

/**
 * ジョブを1件実行し、開始と結果を同じ Sentry Crons のチェックインに記録する。
 *
 * @param db - Drizzle クライアント
 * @param payload - 実行するジョブと予定時刻
 * @param context - ジョブ本体に渡す設定値
 * @throws ジョブ本体が例外を投げた場合は、失敗を記録したうえでそのまま送出する
 */
export async function runScheduledJob(
  db: Database,
  { jobId, scheduledTime }: JobPayload,
  context: JobContext,
): Promise<void> {
  const job = SCHEDULED_JOBS[jobId];
  const checkInId = captureCheckIn(
    { monitorSlug: jobId, status: 'in_progress' },
    {
      schedule: { type: 'crontab', value: job.sentrySchedule },
      timezone: 'Etc/UTC',
      checkinMargin: 5,
      maxRuntime: 5,
      failureIssueThreshold: 1,
      recoveryThreshold: 1,
    },
  );
  let ok = false;
  try {
    ok = await job.run(db, new Date(scheduledTime), context);
  } finally {
    // 戻り値の失敗も例外も、開始時と同じチェックインの失敗として記録する。
    captureCheckIn({ monitorSlug: jobId, checkInId, status: ok ? 'ok' : 'error' });
  }
}
