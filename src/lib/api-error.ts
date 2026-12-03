import { z } from 'zod';

/** API エラーレスポンスのスキーマ（型アサーションを避けるためランタイム検証する） */
const apiErrorSchema = z.object({ message: z.string().optional() });

/**
 * 失敗した API レスポンスから通常の Error を投げる。
 * 本文は一度だけ JSON として読み、文字列の message（空文字列を含む）があればそれを使う。
 * 欠落・非文字列・不正 JSON・本文の読み取り失敗のときは fallbackMessage を使う。
 * HTTP の成否判定は呼び出し側で行う。
 * @param res - 失敗レスポンス（Hono RPC の ClientResponse も受けられるよう json() だけを要求する）
 * @param fallbackMessage - message を取り出せないときの操作ごとの日本語文言
 */
export async function throwApiError(
  res: { json(): Promise<unknown> },
  fallbackMessage: string,
): Promise<never> {
  // HTML など JSON 以外の本文や消費済みの本文でも例外にせず、空として扱う
  const body: unknown = await res.json().catch(() => null);
  const parsed = apiErrorSchema.safeParse(body);
  throw new Error(parsed.success ? (parsed.data.message ?? fallbackMessage) : fallbackMessage);
}
