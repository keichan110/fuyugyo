/**
 * LINE Messaging API の Push と、当月の配信枠の確認。
 *
 * 呼び出し元が結果を判断できるよう例外は投げず、再試行はしない。
 * ログや戻り値には、秘密情報・宛先・本文・応答本文を含めない。
 */

import { z } from 'zod';

import type { LineMessage } from './message';

const API_BASE = 'https://api.line.me/v2/bot/message';
const TIMEOUT_MS = 5000;

const quotaSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }),
  z.object({ type: z.literal('limited'), value: z.number() }),
]);
const consumptionSchema = z.object({ totalUsage: z.number() });

/** Push の結果。失敗は固定の種別か HTTP ステータスだけを持つ */
export type LinePushResult =
  { ok: true } | { ok: false; reason: 'timeout' | 'network_error' | `http_${number}` };

/** 配信枠の API を読み、形式に合う応答だけを返す。 */
async function getJson<T>(accessToken: string, path: string, schema: z.ZodType<T>): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`Unexpected HTTP status: ${response.status}`);
  }
  return schema.parse(await response.json());
}

/**
 * 当月に配信できる残りの通数を調べる。
 *
 * @param accessToken - Messaging API のチャネルアクセストークン
 * @returns 残りの通数。上限がなければ `Infinity`、確認できなければ `null`
 */
export async function fetchLineRemainingQuota(accessToken: string): Promise<number | null> {
  try {
    const [quota, consumption] = await Promise.all([
      getJson(accessToken, '/quota', quotaSchema),
      getJson(accessToken, '/quota/consumption', consumptionSchema),
    ]);
    return quota.type === 'none' ? Infinity : quota.value - consumption.totalUsage;
  } catch {
    return null;
  }
}

/**
 * 1人のユーザーへメッセージを Push する。
 * 同じ再送キーが受理済み（409）の場合は、重複して届かないため成功にする。
 *
 * @param accessToken - Messaging API のチャネルアクセストークン
 * @param input - 宛先の LINE ユーザー ID、メッセージ（1〜5件）、再送キー（UUID）
 * @returns 受け付けられたかどうか。失敗は固定の種別を持つ
 */
export async function sendLinePush(
  accessToken: string,
  { to, messages, retryKey }: { to: string; messages: LineMessage[]; retryKey: string },
): Promise<LinePushResult> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await fetch(`${API_BASE}/push`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-Line-Retry-Key': retryKey,
      },
      body: JSON.stringify({ to, messages }),
      signal,
    });
    // 応答本文は使わないため破棄する。破棄の失敗は配信の成否に影響しない。
    await response.body?.cancel().catch(() => undefined);
    const alreadyAccepted =
      response.status === 409 && response.headers.has('x-line-accepted-request-id');
    if (response.ok || alreadyAccepted) return { ok: true };
    return { ok: false, reason: `http_${response.status}` };
  } catch {
    return { ok: false, reason: signal.aborted ? 'timeout' : 'network_error' };
  }
}
