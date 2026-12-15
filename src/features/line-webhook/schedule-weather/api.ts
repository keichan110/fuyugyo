/**
 * 勤務日カードに添える天気の読み込み（サーバー専用）。
 * 配置は ESLint のサーバー境界に合わせ、`api.ts` にしている。
 */

import type { PublishedShift } from '@/features/shifts/api';
import { loadDailySummaries } from '@/features/weather/api';
import type { Database } from '@/server/db/client';

import type { ScheduleWeather } from '../schedule-message';

/** フッターをタップして開くシフト表のパス */
const SHIFTS_PATH = '/shifts';

/**
 * 勤務のある日の天気を、対象日の範囲でまとめて読む。
 * 天気は補足情報のため、読み込みに失敗しても例外にせず、固定の警告だけを記録して天気なしにする。
 * 例外の本文は DB のクエリ引数を含み得るため記録しない。
 *
 * @param db - Drizzle の DB クライアント
 * @param input - 返信の種類、対象日、勤務枠、アプリのベース URL（`APP_URL`）
 * @returns カードに渡す天気。勤務日がない場合と取得に失敗した場合は undefined
 */
export async function loadScheduleWeather(
  db: Database,
  input: {
    replyType: 'my-schedule' | 'team-schedule';
    dates: readonly string[];
    shifts: readonly PublishedShift[];
    appUrl: string;
  },
): Promise<ScheduleWeather | undefined> {
  const { replyType, dates, shifts, appUrl } = input;
  const workingDates = dates
    .filter((date) =>
      shifts.some((shift) => shift.date === date && shift.assignedInstructors.length > 0),
    )
    .sort();
  const from = workingDates[0];
  const to = workingDates[workingDates.length - 1];
  if (from === undefined || to === undefined) return undefined;

  try {
    const summaries = await loadDailySummaries(db, { from, to });
    if (!summaries) return undefined;
    return { days: summaries.days, linkUri: new URL(SHIFTS_PATH, appUrl).href };
  } catch {
    console.warn('[line-webhook] weather unavailable', { kind: 'weather_error', replyType });
    return undefined;
  }
}
