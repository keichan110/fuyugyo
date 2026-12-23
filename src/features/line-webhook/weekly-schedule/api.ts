/**
 * 週末からの勤務予定の LINE 配信（サーバー専用）。
 *
 * Workers Free の1起動あたりの上限に収めるため、Cron は準備依頼1件だけをキューに登録する。
 * 準備で対象者と配信枠を確認して宛先ごとの依頼に分け、1起動で1人へ送る。
 */

import type { MessageBatch, Queue } from '@cloudflare/workers-types';
import { captureException } from '@sentry/cloudflare';
import { and, eq, isNotNull } from 'drizzle-orm';
import { z } from 'zod';

import { roleSchema } from '@/features/auth/schema';
import { loadPublishedSchedule, type PublishedShift } from '@/features/shifts/api';
import { addDays } from '@/lib/date';
import { scheduleToday } from '@/lib/schedule-date-range';
import { createDb, type Database } from '@/server/db/client';
import { users } from '@/server/db/schema';
import type { LineMessage } from '@/server/line/message';
import { fetchLineRemainingQuota, sendLinePush } from '@/server/line/push';
import type { Env } from '@/server/types';

import { formatScheduleDate } from '../schedule-guide';
import { renderScheduleMessage } from '../schedule-message';
import { loadScheduleWeather } from '../schedule-weather/api';

/** 開始日を含めて表示する日数 */
const PERIOD_DAYS = 7;

// キュー名は wrangler.toml の設定と一致させる
/** 準備依頼のキュー */
export const WEEKLY_SCHEDULE_PREPARE_QUEUE = 'fuyugyo-weekly-line-schedule-prepare';
/** 宛先ごとの送信依頼のキュー */
export const WEEKLY_SCHEDULE_SEND_QUEUE = 'fuyugyo-weekly-line-schedule-send';
/** 処理を完了できなかった依頼が移る、失敗専用のキュー */
export const WEEKLY_SCHEDULE_FAILED_QUEUE = 'fuyugyo-weekly-line-schedule-failed';

/** 予定時刻からこの時間を過ぎた依頼は処理しない */
const EXPIRES_AFTER_MS = 2 * 60 * 60 * 1000;
/** `sendBatch` 1回の件数上限。送信依頼は1件が約100バイトのため、256KB の上限には届かない */
const SEND_BATCH_SIZE = 100;

/** 準備依頼。予定時刻はエポックミリ秒 */
const prepareRequestSchema = z.object({ scheduledTime: z.number().int() });
/** 送信依頼。LINE ID や勤務内容は持たず、送信時に引き直す */
const sendRequestSchema = prepareRequestSchema.extend({ userId: z.string().min(1) });

const INTRO_MESSAGE: LineMessage = {
  type: 'text',
  text: '【週末からの勤務予定】\nあなたの勤務予定があるため、お知らせします。',
};

/** 配信先と、期間内の本人の勤務日 */
type Recipient = {
  userId: string;
  lineUserId: string;
  instructorId: string;
  /** 重複のない勤務日（YYYY-MM-DD）の昇順 */
  workingDates: string[];
};

/**
 * 期間内に勤務があるインストラクターに紐付いた、有効で既知のロールを持つユーザーを選ぶ。
 * 準備と送信直前で同じ条件にするため、送信時は `userId` で1人に絞る。
 */
async function loadRecipients(
  db: Database,
  shifts: PublishedShift[],
  userId?: string,
): Promise<Recipient[]> {
  const datesByInstructorId = new Map<string, Set<string>>();
  for (const shift of shifts) {
    for (const { id } of shift.assignedInstructors) {
      const dates = datesByInstructorId.get(id) ?? new Set<string>();
      datesByInstructorId.set(id, dates.add(shift.date));
    }
  }
  if (datesByInstructorId.size === 0) return [];

  // インストラクター数が D1 のバインド上限を超え得るため、ID ではなく有効な紐付け済みで絞る
  const rows = await db
    .select({
      userId: users.id,
      lineUserId: users.lineUserId,
      role: users.role,
      instructorId: users.instructorId,
    })
    .from(users)
    .where(
      and(
        eq(users.isActive, true),
        isNotNull(users.instructorId),
        userId === undefined ? undefined : eq(users.id, userId),
      ),
    );

  return rows.flatMap(({ userId, lineUserId, role, instructorId }) => {
    if (instructorId === null || !lineUserId || !roleSchema.safeParse(role).success) return [];
    const dates = datesByInstructorId.get(instructorId);
    if (!dates) return [];
    return [{ userId, lineUserId, instructorId, workingDates: [...dates].sort() }];
  });
}

/**
 * 週の開始日とユーザー ID から、再実行でも変わらない UUID（バージョン8）を作る。
 * LINE は同じ再送キーの配信を24時間受け付けないため、重複配信を防げる。
 */
async function buildRetryKey(startDate: string, userId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`weekly-line-schedule:${startDate}:${userId}`),
  );
  const hex = Array.from(new Uint8Array(digest).slice(0, 16), (byte, index) => {
    // UUID のバージョンとバリアントの位置を書き換える
    let value = byte;
    if (index === 6) value = (byte & 0x0f) | 0x80;
    if (index === 8) value = (byte & 0x3f) | 0x80;
    return value.toString(16).padStart(2, '0');
  }).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 配信の失敗を、固定の理由と件数だけで通知する。利用者の識別子は含めない。 */
function captureDeliveryFailure(
  failureKind:
    | 'not_configured'
    | 'quota_unavailable'
    | 'quota_insufficient'
    | 'enqueue_failed'
    | 'push_failed'
    | 'expired'
    | 'invalid_message'
    | 'prepare_failed'
    | 'send_failed'
    | 'dead_letter',
  counts: Record<string, number>,
): void {
  console.error('[weekly-line-schedule] delivery failed', { kind: failureKind, ...counts });
  captureException(new Error(`Operation failed: line.weekly-schedule (${failureKind})`), {
    tags: { endpoint: 'line.weekly-schedule', failureKind },
    extra: counts,
  });
}

/** 予定時刻の翌日から7日間の日付と、その期間の公開済み勤務を読む。 */
async function loadPeriod(db: Database, scheduledTime: number) {
  const startDate = addDays(scheduleToday(new Date(scheduledTime)), 1);
  const dates: [string, ...string[]] = [
    startDate,
    ...Array.from({ length: PERIOD_DAYS - 1 }, (_, index) => addDays(startDate, index + 1)),
  ];
  const shifts = await loadPublishedSchedule(db, startDate, addDays(startDate, PERIOD_DAYS - 1));
  return { startDate, dates, shifts };
}

/**
 * 週次配信の準備依頼をキューに1件登録する。Cron から呼ぶ。
 *
 * @param queue - 準備依頼のキュー
 * @param scheduledTime - 予定時刻。期間、期限、再送キーを決める
 * @returns 登録できたら true。失敗は通知して false
 */
export async function enqueueWeeklyLineSchedule(
  queue: Queue,
  scheduledTime: Date,
): Promise<boolean> {
  try {
    await queue.send({ scheduledTime: scheduledTime.getTime() });
    return true;
  } catch {
    captureDeliveryFailure('enqueue_failed', { requestCount: 1 });
    return false;
  }
}

/**
 * 対象者を選び、全員分の配信枠があれば宛先ごとの送信依頼を登録する。
 * 配信枠の確認は LINE の枠を予約しないため、確認時点の概算になる。
 */
async function prepareDelivery(env: Env, scheduledTime: number): Promise<void> {
  const db = createDb(env.DB);
  const { shifts } = await loadPeriod(db, scheduledTime);
  const recipients = await loadRecipients(db, shifts);
  if (recipients.length === 0) return;

  const targetCount = recipients.length;
  const accessToken = env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN;
  if (!accessToken) return captureDeliveryFailure('not_configured', { targetCount });
  const remaining = await fetchLineRemainingQuota(accessToken);
  if (remaining === null) return captureDeliveryFailure('quota_unavailable', { targetCount });
  // 一部の人にだけ届かないよう、全員分の枠がなければ配信しない
  if (remaining < targetCount) {
    return captureDeliveryFailure('quota_insufficient', { targetCount, remaining });
  }

  for (let queuedCount = 0; queuedCount < targetCount; queuedCount += SEND_BATCH_SIZE) {
    const chunk = recipients.slice(queuedCount, queuedCount + SEND_BATCH_SIZE);
    try {
      await env.WEEKLY_SCHEDULE_SEND_QUEUE.sendBatch(
        chunk.map(({ userId }) => ({ body: { userId, scheduledTime } })),
      );
    } catch {
      // 登録済みの依頼は配信されるため、件数を分けて通知する
      return captureDeliveryFailure('enqueue_failed', {
        targetCount,
        queuedCount,
        failedCount: targetCount - queuedCount,
      });
    }
  }
}

/**
 * 1人へ勤務予定を送る。依頼の登録後に対象から外れた場合は何も送らない。
 * 送信に失敗しても再送しない。
 */
async function deliverToUser(env: Env, userId: string, scheduledTime: number): Promise<void> {
  // 案内に示す時点は、予定時刻ではなくメッセージを作る時刻にする
  const generatedAt = new Date();
  const db = createDb(env.DB);
  const { startDate, dates, shifts } = await loadPeriod(db, scheduledTime);
  const [recipient] = await loadRecipients(db, shifts, userId);
  if (!recipient) return;

  const accessToken = env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN;
  if (!accessToken) return captureDeliveryFailure('not_configured', { targetCount: 1 });

  const { lineUserId, instructorId, workingDates } = recipient;
  const workingDays = workingDates.map(formatScheduleDate).join('・');
  const reply = renderScheduleMessage({
    label: '週末からの勤務予定',
    dates,
    shifts,
    instructorId,
    weather: await loadScheduleWeather(db, { replyType: 'team-schedule', dates }),
    guide: {
      generatedAt,
      liffUrl: env.LINE_LIFF_URL,
      date: startDate,
      altText: `週末からの勤務予定：あなたの勤務は${workingDays}`,
    },
  });
  const result = await sendLinePush(accessToken, {
    to: lineUserId,
    messages: [INTRO_MESSAGE, ...reply],
    retryKey: await buildRetryKey(startDate, userId),
  });
  if (!result.ok) {
    captureDeliveryFailure('push_failed', { targetCount: 1, failedCount: 1, [result.reason]: 1 });
  }
}

/** 依頼の形式と期限を確認してから処理する。 */
async function processRequest<T extends { scheduledTime: number }>(
  schema: z.ZodType<T>,
  body: unknown,
  handle: (request: T) => Promise<void>,
): Promise<void> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) return captureDeliveryFailure('invalid_message', { messageCount: 1 });
  // ちょうど期限の時刻までは処理する
  if (Date.now() - parsed.data.scheduledTime > EXPIRES_AFTER_MS) {
    return captureDeliveryFailure('expired', { messageCount: 1 });
  }
  await handle(parsed.data);
}

/**
 * 週次配信の3つのキューを処理する。
 *
 * 想定内の失敗も予期しない例外も、通知して ack する（再試行しない）。
 * CPU 時間の超過などで処理が打ち切られた依頼は失敗専用キューに移り、件数だけを通知して破棄する。
 *
 * @param batch - 受け取った依頼
 * @param env - Worker のバインディング
 */
export async function handleWeeklyScheduleQueue(batch: MessageBatch, env: Env): Promise<void> {
  if (batch.queue === WEEKLY_SCHEDULE_FAILED_QUEUE) {
    captureDeliveryFailure('dead_letter', { messageCount: batch.messages.length });
    batch.ackAll();
    return;
  }
  const isPrepare = batch.queue === WEEKLY_SCHEDULE_PREPARE_QUEUE;
  for (const message of batch.messages) {
    try {
      if (isPrepare) {
        await processRequest(prepareRequestSchema, message.body, ({ scheduledTime }) =>
          prepareDelivery(env, scheduledTime),
        );
      } else {
        await processRequest(sendRequestSchema, message.body, ({ userId, scheduledTime }) =>
          deliverToUser(env, userId, scheduledTime),
        );
      }
    } catch {
      // 例外の本文は DB のクエリ引数を含み得るため、通知にもログにも出さない
      captureDeliveryFailure(isPrepare ? 'prepare_failed' : 'send_failed', { messageCount: 1 });
    }
    message.ack();
  }
}
