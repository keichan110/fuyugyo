import { eq, exists, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';

import { loadUnansweredSummary } from '@/features/availabilities/answer-status/api';
import { departmentCodeSchema } from '@/features/departments/schema';
import { buildNotificationStatements } from '@/features/notifications/api';
import type { NotificationInput } from '@/features/notifications/schema';
import { formatDate, parseDate } from '@/lib/date';
import { scheduleToday } from '@/lib/schedule-date-range';
import type { Database } from '@/server/db/client';
import { availabilityRequests } from '@/server/db/schema';

import {
  availabilityRequestEventKey,
  buildAvailabilityRequestNotification,
} from '../notifications';

/** 催促の段階。締切の3日前（2日前まで補完）と前日の2段階。 */
export type ReminderStage = 'd3' | 'd1';

/** 1回の batch に載せる通知の上限。 */
const BATCH_SIZE = 50;

/** 今日が締切の何日前かを返す。 */
function daysUntil(deadline: string, today: string): number {
  return (parseDate(deadline).getTime() - parseDate(today).getTime()) / (24 * 60 * 60 * 1000);
}

/**
 * 今日に催促すべき段階を返す。締切3日前と、取りこぼしを補う2日前は `d3`、前日は `d1`。
 * それ以外の日（締切当日以降を含む）は催促しない。
 */
export function resolveReminderStage(deadline: string, today: string): ReminderStage | null {
  const remaining = daysUntil(deadline, today);
  if (remaining === 3 || remaining === 2) return 'd3';
  if (remaining === 1) return 'd1';
  return null;
}

/** 催促を実行した依頼ごとの結果。 */
export type ReminderRunResult = {
  requestId: string;
  stage: ReminderStage;
  /** 未入力が残る宛先ユーザーの数（保存済みの重複分を含む） */
  targetCount: number;
};

/**
 * 催促通知を保存するステートメントを通知ごとの組で組み立てる（サーバー専用）。依頼 ID を指定した依頼が
 * 実行時点でまだ存在する場合にだけ保存する。催促の判定から保存までの間に依頼が
 * 取り下げ・上書きされても、過去の依頼への通知を新たに作らないための条件付き INSERT。
 * 同じユーザー・同じ `eventKey` の通知が保存済みなら何もしない。
 * `supersededByEventKey` を渡すと、同じユーザーにそのキーの通知がある場合は置き換えも保存も行わない
 * （遅れて実行された d3 が d1 を置き換えないための指定）。
 *
 * @param db - Drizzle クライアント
 * @param requestId - 通知の元になった回答依頼の ID
 * @param inputs - 保存する通知（宛先ユーザーごとに1件）
 * @param supersededByEventKey - より新しい出来事の `eventKey`
 * @returns 通知1件につき1つの組
 * @throws {z.ZodError} 入力が不正な場合
 */
export function buildReminderInserts(
  db: Database,
  requestId: string,
  inputs: readonly NotificationInput[],
  supersededByEventKey?: string,
): BatchItem<'sqlite'>[][] {
  return buildNotificationStatements(db, inputs, {
    supersededByEventKey,
    condition: exists(
      db
        .select({ one: sql`1` })
        .from(availabilityRequests)
        .where(eq(availabilityRequests.id, requestId)),
    ),
  });
}

/**
 * 回答依頼の催促を実行し、未入力が残るメンバーへアプリ内通知を保存する（サーバー専用）。
 * スケジューラから日本時間0時台に呼ぶ想定で、DB と実行日時を引数に取る。
 *
 * 宛先は在籍中・依頼部門の資格保有・有効なユーザーに紐づくインストラクターのうち、
 * 日本時間の今日と開始日の遅い方から終了日までに未入力が残る人。
 * 依頼 ID と段階を eventKey にするため、同じ段階の再実行では二重に通知しない。
 * 同じユーザー・部門の作成通知や前の段階の通知は置き換え、回答済みで対象外のユーザーの通知は期限まで残す。
 *
 * @param db - Drizzle クライアント
 * @param now - 実行日時
 * @returns 催促の段階に当たった依頼ごとの結果
 */
export async function runAvailabilityReminders(
  db: Database,
  now: Date,
): Promise<ReminderRunResult[]> {
  const today = scheduleToday(now);
  const requests = await db.select().from(availabilityRequests);
  const results = await Promise.all(
    requests.map(async (request) => {
      const deadline = formatDate(request.deadlineDate);
      const stage = resolveReminderStage(deadline, today);
      if (!stage) return null;

      const startDate = formatDate(request.startDate);
      const endDate = formatDate(request.endDate);
      const departmentCode = departmentCodeSchema.parse(request.departmentCode);
      const countFrom = startDate > today ? startDate : today;
      if (countFrom > endDate) return null;

      const entries = await loadUnansweredSummary(db, departmentCode, countFrom, endDate);
      const targets = entries.flatMap((entry) =>
        entry.linkedUserId !== null && entry.firstUnansweredDate !== null
          ? [{ userId: entry.linkedUserId, firstUnansweredDate: entry.firstUnansweredDate }]
          : [],
      );

      const source = {
        requestId: request.id,
        departmentCode,
        startDate,
        endDate,
        deadlineDate: deadline,
      };
      const groups = buildReminderInserts(
        db,
        request.id,
        targets.map(({ userId, firstUnansweredDate }) =>
          buildAvailabilityRequestNotification(source, stage, userId, firstUnansweredDate),
        ),
        // 遅れて実行された d3 が、同じ依頼・同じユーザーの d1 を置き換えないようにする
        stage === 'd3' ? availabilityRequestEventKey(request.id, 'd1') : undefined,
      );
      // 部門内では D1 への書き込みが集中しないよう、各バッチを順に実行する。
      let pending = Promise.resolve();
      for (let index = 0; index < groups.length; index += BATCH_SIZE) {
        // 通知ごとの組を50通知ずつ展開して1回の batch にする
        const [first, ...rest] = groups.slice(index, index + BATCH_SIZE).flat();
        if (first) {
          pending = pending.then(async () => {
            await db.batch([first, ...rest]);
          });
        }
      }
      await pending;
      return { requestId: request.id, stage, targetCount: targets.length };
    }),
  );
  return results.filter((result) => result !== null);
}
