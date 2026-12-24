import type {
  ExecutionContext,
  MessageBatch,
  ScheduledController,
} from '@cloudflare/workers-types';
import { captureException, withSentry } from '@sentry/cloudflare';
import { Hono } from 'hono';
import { csrf } from 'hono/csrf';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';

import { authRoute } from '@/features/auth/api';
import { availabilitiesRoute } from '@/features/availabilities/api';
import { availabilityRequestsRoute } from '@/features/availability-requests/api';
import { certificationRequirementsRoute } from '@/features/certification-requirements/api';
import { certificationsRoute } from '@/features/certifications/api';
import { departmentShiftTypesRoute } from '@/features/department-shift-types/api';
import { healthRoute } from '@/features/health/api';
import { instructorsRoute } from '@/features/instructors/api';
import { invitationsRoute } from '@/features/invitations/api';
import { liffRoute } from '@/features/liff/api';
import { lineWebhookRoute } from '@/features/line-webhook/api';
import {
  handleWeeklyScheduleQueue,
  WEEKLY_SCHEDULE_PREPARE_QUEUE,
  WEEKLY_SCHEDULE_SEND_QUEUE,
} from '@/features/line-webhook/weekly-schedule/api';
import { managerManualRoute } from '@/features/manual/api';
import { notificationsRoute } from '@/features/notifications/api';
import { postingsRoute } from '@/features/postings/api';
import { publicPostingRoute } from '@/features/postings/public/api';
import { seasonAnalysisRoute } from '@/features/season-analysis/api';
import { shiftTypesRoute } from '@/features/shift-types/api';
import { shiftsRoute } from '@/features/shifts/api';
import { usersRoute } from '@/features/users/api';
import { weatherRoute } from '@/features/weather/api';
import { createDb } from '@/server/db/client';
import { DEAD_LETTER_QUEUE, handleDeadLetterQueue, handleUnknownQueue } from '@/server/dead-letter';
import { runScheduledJob, selectDueJobs } from '@/server/scheduler';
import { captureServerError, workerSentryOptions } from '@/server/sentry';
import type { Env } from '@/server/types';

const app = new Hono<{ Bindings: Env }>();

// API レスポンスにセキュリティヘッダを付与する（CSP はデフォルトで無効のためここでは付与しない）
app.use('*', secureHeaders());

// CSRF 多層防御: Origin/Sec-Fetch-Site を検証し、クロスサイトの状態変更リクエストを拒否する
// （Cookie の SameSite=Lax に加えた保険。同一オリジンの正規リクエストは通過する）
app.use('*', csrf());

/**
 * 中央エラーハンドラ。
 * `HTTPException` は指定ステータスで、それ以外は 500 で統一形 `{ message }` に変換する。
 * 成功ルートのレスポンス型を汚さないため、エラーはここに集約する。
 */
app.onError((err, c) => {
  captureServerError(err);
  if (err instanceof HTTPException) {
    return c.json({ message: err.message }, err.status);
  }
  // 予期せぬ例外は Cloudflare Logs に残し、原因調査できるようにする
  console.error('[onError] Unhandled error:', err);
  return c.json({ message: 'Internal Server Error' }, 500);
});

// 各 feature の Hono ルートを mount する。クライアントは AppType を type import するだけ。
const routes = app
  .route('/api/health', healthRoute)
  .route('/api/auth', authRoute)
  .route('/api/availabilities', availabilitiesRoute)
  .route('/api/availability-requests', availabilityRequestsRoute)
  .route('/api/certifications', certificationsRoute)
  .route('/api/certification-requirements', certificationRequirementsRoute)
  .route('/api/department-shift-types', departmentShiftTypesRoute)
  .route('/api/shift-types', shiftTypesRoute)
  .route('/api/instructors', instructorsRoute)
  .route('/api/invitations', invitationsRoute)
  .route('/api/liff', liffRoute)
  .route('/api/line/webhook', lineWebhookRoute)
  .route('/api/notifications', notificationsRoute)
  .route('/api/postings', postingsRoute)
  .route('/api/users', usersRoute)
  .route('/api/shifts', shiftsRoute)
  .route('/api/season-analysis', seasonAnalysisRoute)
  .route('/api/weather', weatherRoute);

// マネージャー向け利用ガイドは API ではないため、RPC の型（AppType）に含めない別の mount にする
app.route('/manual/manager', managerManualRoute);
// ログインなしで PDF を開く公開リンク。認証・DB を使わず、RPC の型にも含めない
app.route('/p', publicPostingRoute);

/** Hono RPC 用のアプリ型。クライアントは `import type { AppType }` でのみ参照する。 */
export type AppType = typeof routes;

/**
 * Cron Trigger のハンドラ。予定時刻に該当するジョブを実行して `waitUntil` に載せ、
 * Sentry が通知を flush する前に処理が完了するよう、同じ Promise を返す。
 * 1件の例外はジョブ ID とともに記録し、ほかのジョブの完了待ちは続ける。
 */
function scheduled(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
): Promise<void> {
  const db = createDb(env.DB);
  const context = { weeklySchedulePrepareQueue: env.WEEKLY_SCHEDULE_PREPARE_QUEUE };
  const task = Promise.allSettled(
    selectDueJobs(controller.scheduledTime).map((payload) =>
      runScheduledJob(db, payload, context).catch((error: unknown) => {
        console.error(`[scheduler] job failed: ${payload.jobId}`, error);
        captureException(error, { tags: { jobId: payload.jobId } });
      }),
    ),
  ).then(() => undefined);
  ctx.waitUntil(task);
  return task;
}

/** キュー名ごとの処理に振り分ける。 */
async function routeQueue(batch: MessageBatch, env: Env): Promise<void> {
  switch (batch.queue) {
    case WEEKLY_SCHEDULE_PREPARE_QUEUE:
    case WEEKLY_SCHEDULE_SEND_QUEUE:
      return handleWeeklyScheduleQueue(batch, env);
    case DEAD_LETTER_QUEUE:
      return handleDeadLetterQueue(batch);
    default:
      return handleUnknownQueue(batch);
  }
}

/** キューのハンドラ。`scheduled` と同じく完了を待たせる。 */
function queue(batch: MessageBatch, env: Env, ctx: ExecutionContext): Promise<void> {
  const task = routeQueue(batch, env);
  ctx.waitUntil(task);
  return task;
}

// Hono アプリに scheduled と queue を足して export する。`fetch` / `request` はそのまま使える
export default withSentry(workerSentryOptions, Object.assign(routes, { scheduled, queue }));
