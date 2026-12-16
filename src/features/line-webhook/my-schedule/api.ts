/**
 * 本人の直近の勤務予定の返信（サーバー専用）。受信・認可・送信は呼び出し元が担当する。
 */

import { loadPublishedScheduleByDates, loadUpcomingWorkingDates } from '@/features/shifts/api';
import { scheduleToday } from '@/lib/schedule-date-range';
import type { Database } from '@/server/db/client';
import type { LineReplyUser } from '@/server/line/reply-user';

import { buildScheduleGuide, type ScheduleReply } from '../schedule-guide';
import { renderScheduleMessage } from '../schedule-message';
import { loadScheduleWeather } from '../schedule-weather/api';

const UNLINKED_TEXT = 'インストラクター情報が紐付いていないため、勤務予定を確認できません。';
const NO_UPCOMING_TEXT = '今後の勤務予定はありません';

/**
 * 日本時間の当日以降で本人が担当する直近の勤務日について、その日の公開済み勤務を返信メッセージにする。
 *
 * @param db - Drizzle の DB クライアント
 * @param user - 返信を許可されたユーザー。対象日の選定と本人の強調に使う
 * @param options - 生成日時（当日の判定と時点の表示に使う）、`LINE_LIFF_URL` の値
 * @returns 勤務日ごとのカードと案内の2件、または未紐付けか今後の勤務予定がないことを知らせる案内の1件
 */
export async function buildMyScheduleMessage(
  db: Database,
  user: LineReplyUser,
  { generatedAt, liffUrl }: { generatedAt: Date; liffUrl: string | undefined },
): Promise<ScheduleReply> {
  const { instructorId } = user;
  const today = scheduleToday(generatedAt);
  // ボタンは直近の勤務日が変わっても最新を見られるよう、生成時点の今日を開く
  const guide = { generatedAt, liffUrl, date: today };
  const emptyReply = (text: string): ScheduleReply => [
    buildScheduleGuide({
      ...guide,
      emptyContents: [{ type: 'text', text, size: 'sm', color: '#425567', wrap: true }],
    }),
  ];
  if (!instructorId) return emptyReply(UNLINKED_TEXT);

  const candidates = await loadUpcomingWorkingDates(db, instructorId, today);
  const shifts = await loadPublishedScheduleByDates(db, candidates);
  // 候補日の選定後に非公開化や割り当て解除があった日は、本人の勤務日として表示しない
  const [first, ...rest] = candidates.filter((date) =>
    shifts.some(
      (shift) =>
        shift.date === date &&
        shift.assignedInstructors.some((member) => member.id === instructorId),
    ),
  );
  if (!first) return emptyReply(NO_UPCOMING_TEXT);

  const dates: [string, ...string[]] = [first, ...rest];
  const weather = await loadScheduleWeather(db, { replyType: 'my-schedule', dates });
  return renderScheduleMessage({
    label: '直近の勤務予定',
    dates,
    shifts,
    instructorId,
    weather,
    guide,
  });
}
