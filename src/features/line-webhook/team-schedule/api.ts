/**
 * 全体の勤務予定の返信（サーバー専用）。受信・認可・送信は呼び出し元が担当する。
 */

import { loadPublishedSchedule } from '@/features/shifts/api';
import { addDays } from '@/lib/date';
import type { Database } from '@/server/db/client';
import type { LineReplyUser } from '@/server/line/reply-user';

import type { ScheduleReply } from '../schedule-guide';
import { renderScheduleMessage } from '../schedule-message';
import { loadScheduleWeather } from '../schedule-weather/api';

/** 開始日を含めて表示する日数 */
const PERIOD_DAYS = 7;

/**
 * 開始日から7日間の公開済み勤務を返信メッセージにする。
 *
 * @param db - Drizzle の DB クライアント
 * @param user - 返信を許可されたユーザー。本人の強調に使う
 * @param options - 期間の開始日（YYYY-MM-DD）、生成日時、`LINE_LIFF_URL` の値
 * @returns 日付ごとのカードと案内の2件、または勤務予定がないことを知らせる案内の1件
 */
export async function buildTeamScheduleMessage(
  db: Database,
  user: LineReplyUser,
  {
    startDate,
    generatedAt,
    liffUrl,
  }: { startDate: string; generatedAt: Date; liffUrl: string | undefined },
): Promise<ScheduleReply> {
  const dateAfter = (days: number) => addDays(startDate, days);
  const dates: [string, ...string[]] = [
    startDate,
    ...Array.from({ length: PERIOD_DAYS - 1 }, (_, index) => dateAfter(index + 1)),
  ];
  const shifts = await loadPublishedSchedule(db, startDate, dateAfter(PERIOD_DAYS - 1));

  const weather = await loadScheduleWeather(db, { replyType: 'team-schedule', dates });

  return renderScheduleMessage({
    label: '全体の勤務予定',
    dates,
    shifts,
    instructorId: user.instructorId,
    weather,
    guide: { generatedAt, liffUrl, date: startDate },
  });
}
