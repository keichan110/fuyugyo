/**
 * 日付カードに添える天気の読み込み（サーバー専用）。
 * 配置は ESLint のサーバー境界に合わせ、`api.ts` にしている。
 */

import { loadDailySummaries } from '@/features/weather/api';
import type { Database } from '@/server/db/client';

import type { ScheduleWeather } from '../schedule-message';

/** フッターをタップして開くシフト表のパス */
const SHIFTS_PATH = '/shifts';

/**
 * 表示対象日の天気を範囲でまとめて読む。
 * 天気は補足情報のため、読み込みに失敗しても例外にせず、固定の警告だけを記録して天気なしにする。
 * 例外の本文は DB のクエリ引数を含み得るため記録しない。
 *
 * @param db - Drizzle の DB クライアント
 * @param input - 返信の種類、対象日、アプリのベース URL（`APP_URL`）
 * @returns カードに渡す天気。対象日がない場合と取得に失敗した場合は undefined
 */
export async function loadScheduleWeather(
  db: Database,
  input: {
    replyType: 'my-schedule' | 'team-schedule';
    dates: readonly string[];
    appUrl: string;
  },
): Promise<ScheduleWeather | undefined> {
  const { replyType, dates, appUrl } = input;
  const sortedDates = [...dates].sort();
  const from = sortedDates[0];
  const to = sortedDates[sortedDates.length - 1];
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
