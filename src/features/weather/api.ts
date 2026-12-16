import { and, desc, eq, gte, lt } from 'drizzle-orm';
import { Hono } from 'hono';

import { addDays } from '@/lib/date';
import { createDb, type Database } from '@/server/db/client';
import {
  weatherFetchLogs,
  weatherFetchState,
  weatherPoints,
  weatherSteps,
} from '@/server/db/schema';
import { requireAuth, requireRole, type AuthVariables } from '@/server/middleware/auth';
import type { Env } from '@/server/types';
import { jsonBody, queryParams } from '@/server/validate';

import {
  jstDateString,
  jstMidnightToUtc,
  summarizeDay,
  type DaySummary,
  type StepRow,
} from './daily';
import {
  updateWeatherPointSchema,
  WEATHER_POINT_ID,
  WEATHER_SOURCE,
  weatherStepsQuerySchema,
} from './schema';

/** 日別サマリーの取得結果 */
export type DailySummaries = {
  /** 予報地点の ID */
  pointId: string;
  /** データのある日だけの日別サマリー（日付順） */
  days: DaySummary[];
};

/**
 * 予報地点の時間別ステップを読み、JST の日付ごとに集計する。
 *
 * @param db - Drizzle の DB クライアント
 * @param range - 取得範囲（JST の日付）。`from` 以降を読み、`to` を指定したときはその日の終わりまで
 * @returns 地点と日別サマリー。地点が未登録なら null
 */
export async function loadDailySummaries(
  db: Database,
  range: { from: string; to?: string },
): Promise<DailySummaries | null> {
  const [point] = await db
    .select()
    .from(weatherPoints)
    .where(eq(weatherPoints.id, WEATHER_POINT_ID))
    .limit(1);
  if (!point) return null;

  const rows = await db
    .select()
    .from(weatherSteps)
    .where(
      and(
        eq(weatherSteps.pointId, point.id),
        eq(weatherSteps.source, WEATHER_SOURCE),
        gte(weatherSteps.time, jstMidnightToUtc(range.from)),
        // 終了日の翌日 0:00（JST）を排他的な上限にする
        range.to === undefined
          ? undefined
          : lt(weatherSteps.time, jstMidnightToUtc(addDays(range.to, 1))),
      ),
    )
    .orderBy(weatherSteps.time);

  // JST の日付ごとにまとめ、データのある日だけを集計する（rows は時刻順なので日付順になる）
  const stepsByDate = new Map<string, StepRow[]>();
  for (const row of rows) {
    const date = jstDateString(row.time);
    const steps = stepsByDate.get(date) ?? [];
    steps.push(row);
    stepsByDate.set(date, steps);
  }
  const days = [...stepsByDate.entries()].map(([date, steps]) => summarizeDay(date, steps));
  return { pointId: point.id, days };
}

/**
 * 天気（予報地点・日別サマリー）の Hono ルート。
 * 予報地点は1件だけ持つマスターデータで、設定の変更は ADMIN に限る。
 * 天気データの取得は Cron（`@/server/weather-fetcher`）が行い、ここでは D1 のみを読む。
 */
export const weatherRoute = new Hono<{
  Bindings: Env;
  Variables: AuthVariables;
}>()
  /** 予報地点を返す（未登録なら null）（ADMIN） */
  .get('/point', requireAuth, requireRole('ADMIN'), async (c) => {
    const db = createDb(c.env.DB);
    const [row] = await db
      .select()
      .from(weatherPoints)
      .where(eq(weatherPoints.id, WEATHER_POINT_ID))
      .limit(1);
    return c.json(row ?? null);
  })
  /**
   * 予報地点を登録・更新する（ADMIN）。行は常に1件に保つ。
   * 座標・標高が変わったときは取得状態を消す。古い地点の Last-Modified で
   * If-Modified-Since を送ると 304 が返り、新地点の予報が取得できなくなるため。
   */
  .put(
    '/point',
    requireAuth,
    requireRole('ADMIN'),
    jsonBody(updateWeatherPointSchema),
    async (c) => {
      const input = c.req.valid('json');
      const db = createDb(c.env.DB);
      const [existing] = await db
        .select()
        .from(weatherPoints)
        .where(eq(weatherPoints.id, WEATHER_POINT_ID))
        .limit(1);

      const locationChanged =
        !existing ||
        existing.latitude !== input.latitude ||
        existing.longitude !== input.longitude ||
        existing.elevationM !== input.elevationM;

      // 固定IDで upsert するため、同時に初回保存が走っても DB レベルで行は1件に保たれる。
      // upsert では $onUpdate が効かないので updatedAt は明示的に更新する
      const upsert = db
        .insert(weatherPoints)
        .values({ id: WEATHER_POINT_ID, ...input })
        .onConflictDoUpdate({
          target: weatherPoints.id,
          set: { ...input, updatedAt: new Date() },
        })
        .returning();
      if (!locationChanged) {
        const [updated] = await upsert;
        return c.json(updated ?? null);
      }

      const [[updated]] = await db.batch([
        upsert,
        db.delete(weatherFetchState).where(eq(weatherFetchState.pointId, WEATHER_POINT_ID)),
      ]);
      return c.json(updated ?? null);
    },
  )
  /**
   * JST の今日以降の日別サマリーを返す（ログイン済みなら全ロール）。
   * 時間別ステップから表示時に集計する。地点未登録・データなしなら空配列。
   */
  .get('/daily', requireAuth, async (c) => {
    const db = createDb(c.env.DB);
    const summaries = await loadDailySummaries(db, { from: jstDateString(new Date()) });
    if (!summaries || summaries.days.length === 0) {
      return c.json({ days: [], lastFetchedAt: null });
    }
    const { pointId, days } = summaries;

    // 最終取得時刻の2クエリは互いに独立なので並列に実行する
    const [[lastOk], [state]] = await Promise.all([
      db
        .select({ fetchedAt: weatherFetchLogs.fetchedAt })
        .from(weatherFetchLogs)
        .where(
          and(
            eq(weatherFetchLogs.pointId, pointId),
            eq(weatherFetchLogs.source, WEATHER_SOURCE),
            eq(weatherFetchLogs.ok, true),
          ),
        )
        .orderBy(desc(weatherFetchLogs.fetchedAt))
        .limit(1),
      db
        .select({ lastFetchedAt: weatherFetchState.lastFetchedAt })
        .from(weatherFetchState)
        .where(
          and(eq(weatherFetchState.pointId, pointId), eq(weatherFetchState.source, WEATHER_SOURCE)),
        )
        .limit(1),
    ]);

    return c.json({ days, lastFetchedAt: lastOk?.fetchedAt ?? state?.lastFetchedAt ?? null });
  })
  /**
   * 指定日（JST 0:00〜24:00）に開始するステップを時刻順に返す（ログイン済みなら全ロール）。
   * 日別行の展開表示用。地点未登録なら空配列。
   */
  .get('/steps', requireAuth, queryParams(weatherStepsQuerySchema), async (c) => {
    const { date } = c.req.valid('query');
    const db = createDb(c.env.DB);
    const [point] = await db
      .select()
      .from(weatherPoints)
      .where(eq(weatherPoints.id, WEATHER_POINT_ID))
      .limit(1);
    if (!point) return c.json({ steps: [] });

    const from = jstMidnightToUtc(date);
    const to = new Date(from.getTime() + 24 * 60 * 60 * 1000);
    const rows = await db
      .select({
        time: weatherSteps.time,
        stepHours: weatherSteps.stepHours,
        condition: weatherSteps.condition,
        temperatureC: weatherSteps.temperatureC,
        precipitationMm: weatherSteps.precipitationMm,
        windSpeedMs: weatherSteps.windSpeedMs,
      })
      .from(weatherSteps)
      .where(
        and(
          eq(weatherSteps.pointId, point.id),
          eq(weatherSteps.source, WEATHER_SOURCE),
          gte(weatherSteps.time, from),
          lt(weatherSteps.time, to),
        ),
      )
      .orderBy(weatherSteps.time);
    return c.json({ steps: rows });
  });
