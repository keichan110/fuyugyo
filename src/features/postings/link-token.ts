/**
 * 公開リンクのトークンの署名と検証（サーバー専用）。
 * トークンは `base64url(内容).base64url(HMAC-SHA256)` の形式で、DB を参照せずに検証する。
 */

import { z } from 'zod';

import { departmentCodeSchema, type DepartmentCode } from '@/features/departments/schema';

/** リンクの有効期間（発行から7日間） */
export const POSTING_LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const payloadSchema = z.object({
  departmentCode: departmentCodeSchema,
  /** PDF の R2 キー */
  key: z.string().min(1),
  /** 失効する時刻（エポックミリ秒） */
  expiresAt: z.number().int(),
});

/** 署名対象の内容 */
export type PostingLinkPayload = {
  departmentCode: DepartmentCode;
  key: string;
  expiresAt: number;
};

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function importKey(secret: string, usage: 'sign' | 'verify') {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage],
  );
}

/**
 * 公開リンクのトークンを作る。
 *
 * @param payload - 部門、PDF の R2 キー、失効時刻
 * @param secret - 署名用シークレット（`POSTINGS_LINK_SECRET`）
 * @returns URL のパスにそのまま使えるトークン
 */
export async function signPostingToken(
  payload: PostingLinkPayload,
  secret: string,
): Promise<string> {
  const body = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign(
    'HMAC',
    await importKey(secret, 'sign'),
    new TextEncoder().encode(body),
  );
  return `${body}.${toBase64Url(new Uint8Array(signature))}`;
}

/**
 * 公開リンクのトークンを検証する。
 *
 * @param token - URL から取り出したトークン
 * @param secret - 署名用シークレット
 * @param now - 現在時刻（エポックミリ秒）
 * @returns 有効な場合は内容。形式不正・署名不一致・期限切れ（失効時刻と同時刻を含む）は null
 */
export async function verifyPostingToken(
  token: string,
  secret: string,
  now: number,
): Promise<PostingLinkPayload | null> {
  const [body, signature, ...rest] = token.split('.');
  if (!body || !signature || rest.length > 0) return null;

  const key = await importKey(secret, 'verify');
  let payload: unknown;
  try {
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      fromBase64Url(signature),
      new TextEncoder().encode(body),
    );
    if (!valid) return null;
    payload = JSON.parse(new TextDecoder().decode(fromBase64Url(body)));
  } catch {
    // base64url や JSON として読めないトークンは無効として扱う
    return null;
  }

  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success || now >= parsed.data.expiresAt) return null;
  return parsed.data;
}
