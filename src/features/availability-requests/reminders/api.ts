import { loadAnswerStatus } from '@/features/availabilities/answer-status/api';
import { DEPARTMENT_LABELS, departmentCodeSchema } from '@/features/departments/schema';
import { buildNotificationInserts } from '@/features/notifications/api';
import { scheduleToday } from '@/lib/schedule-date-range';
import type { Database } from '@/server/db/client';
import { availabilityRequests } from '@/server/db/schema';

/** 催促の段階。締切の3日前（2日前まで補完）と前日の2段階。 */
export type ReminderStage = 'd3' | 'd1';

/** 1回の batch に載せる INSERT の上限。 */
const BATCH_SIZE = 50;

/** 今日が締切の何日前かを返す。 */
function daysUntil(deadline: string, today: string): number {
  return (
    (new Date(`${deadline}T00:00:00.000Z`).getTime() -
      new Date(`${today}T00:00:00.000Z`).getTime()) /
    (24 * 60 * 60 * 1000)
  );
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

/** YYYY-MM-DD を表示用の YYYY/MM/DD にする。 */
function formatDisplayDate(date: string): string {
  return date.replaceAll('-', '/');
}

/** 催促を実行した依頼ごとの結果。 */
export type ReminderRunResult = {
  requestId: string;
  stage: ReminderStage;
  /** 未入力が残る宛先ユーザーの数（保存済みの重複分を含む） */
  targetCount: number;
};

/**
 * 回答依頼の催促を実行し、未入力が残るメンバーへアプリ内通知を保存する（サーバー専用）。
 * スケジューラから日本時間0時台に呼ぶ想定で、DB と実行日時を引数に取る。
 *
 * 宛先は在籍中・依頼部門の資格保有・有効なユーザーに紐づくインストラクターのうち、
 * 日本時間の今日と開始日の遅い方から終了日までに未入力が残る人。
 * 依頼 ID と段階を eventKey にするため、同じ段階の再実行では二重に通知しない。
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
  const results: ReminderRunResult[] = [];

  for (const request of requests) {
    const deadline = request.deadlineDate.toISOString().slice(0, 10);
    const stage = resolveReminderStage(deadline, today);
    if (!stage) continue;

    const startDate = request.startDate.toISOString().slice(0, 10);
    const endDate = request.endDate.toISOString().slice(0, 10);
    const departmentCode = departmentCodeSchema.parse(request.departmentCode);
    const countFrom = startDate > today ? startDate : today;
    if (countFrom > endDate) continue;

    const entries = await loadAnswerStatus(db, departmentCode, countFrom, endDate);
    const targets = entries.flatMap((entry) =>
      entry.linkedUserId !== null && entry.unansweredCount > 0
        ? [{ userId: entry.linkedUserId, unansweredDates: entry.unansweredDates }]
        : [],
    );

    const eventKey = `availability-request:v1:${request.id}:${stage}`;
    const period = `${formatDisplayDate(startDate)}〜${formatDisplayDate(endDate)}`;
    const inserts = buildNotificationInserts(
      db,
      targets.map(({ userId, unansweredDates }) => ({
        userId,
        title: stage === 'd1' ? 'シフト希望の締切は明日です' : 'シフト希望の回答をお願いします',
        body: [
          `部門: ${DEPARTMENT_LABELS[departmentCode]}`,
          `対象期間: ${period}`,
          `締切: ${formatDisplayDate(deadline)}`,
          `未入力: ${unansweredDates.length}日`,
        ].join('\n'),
        actionUrl: `/availabilities?month=${(unansweredDates[0] ?? countFrom).slice(0, 7)}`,
        eventKey,
      })),
    );
    for (let index = 0; index < inserts.length; index += BATCH_SIZE) {
      const [first, ...rest] = inserts.slice(index, index + BATCH_SIZE);
      if (first) await db.batch([first, ...rest]);
    }
    results.push({ requestId: request.id, stage, targetCount: targets.length });
  }
  return results;
}
