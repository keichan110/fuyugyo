/**
 * LINE Messaging API の Webhook。
 * LINE Login とは別チャネルの認証情報を使い、受信は Webhook 署名で認証する。
 */

import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';

import { scheduleToday } from '@/lib/schedule-date-range';
import { createDb, type Database } from '@/server/db/client';
import type { LineMessage } from '@/server/line/message';
import { sendLineReply } from '@/server/line/reply';
import { findLineReplyUser, type LineReplyUser } from '@/server/line/reply-user';
import { assignInstructorRichMenu } from '@/server/line/rich-menu';
import {
  INSTRUCTOR_MENU_TEXTS,
  isInstructorMenuText,
  type InstructorMenuText,
} from '@/server/line/rich-menu-texts';
import type { Env } from '@/server/types';

import { buildAnnouncementsMessage } from './announcements/api';
import { buildFollowGuideMessage } from './follow-guide';
import { buildMyScheduleMessage } from './my-schedule/api';
import {
  lineFollowEventSchema,
  lineFollowGuideEventSchema,
  lineMessageEventSchema,
  lineWebhookBodySchema,
  type LineFollowGuideEvent,
  type LineMessageEvent,
} from './schema';
import { buildTeamScheduleMessage } from './team-schedule/api';

/** メニュー文言ごとの返信内容。文言を追加すると定義漏れが型エラーになる */
const REPLY_BUILDERS: Record<
  InstructorMenuText,
  (db: Database, user: LineReplyUser, env: Env, now: Date) => Promise<LineMessage[]>
> = {
  [INSTRUCTOR_MENU_TEXTS.teamSchedule]: (db, user, env, now) =>
    buildTeamScheduleMessage(db, user, {
      startDate: scheduleToday(now),
      generatedAt: now,
      liffUrl: env.LINE_LIFF_URL,
    }),
  [INSTRUCTOR_MENU_TEXTS.mySchedule]: (db, user, env, now) =>
    buildMyScheduleMessage(db, user, { generatedAt: now, liffUrl: env.LINE_LIFF_URL }),
  [INSTRUCTOR_MENU_TEXTS.announcements]: async (db, user) => [
    await buildAnnouncementsMessage(db, user),
  ],
};
const GUIDANCE_TEXT = 'このアカウントでは個別の返信を行っていません。メニューからご利用ください。';

/**
 * 受信したバイト列に対する署名（HMAC-SHA256 の Base64 表現）を検証する。
 * Base64 として解釈できない署名は不一致として扱う。
 */
async function verifySignature(
  channelSecret: string,
  signature: string,
  body: ArrayBuffer,
): Promise<boolean> {
  let signatureBytes: Uint8Array<ArrayBuffer>;
  try {
    signatureBytes = Uint8Array.from(atob(signature), (char) => char.charCodeAt(0));
  } catch {
    return false;
  }
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(channelSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  return crypto.subtle.verify('HMAC', key, signatureBytes, body);
}

/** 本文を解析してイベント一覧を取り出す。形式が不正なら 400 を投げる。 */
function parseEvents(body: ArrayBuffer): unknown[] {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(body));
  } catch {
    throw new HTTPException(400, { message: 'Invalid JSON' });
  }
  const parsed = lineWebhookBodySchema.safeParse(json);
  if (!parsed.success) {
    throw new HTTPException(400, { message: 'Invalid webhook body' });
  }
  return parsed.data.events;
}

/** 返信対象のイベント。メッセージへの返信と、初回友だち追加の使い方ガイドを区別する */
type ReplyTarget = LineMessageEvent | LineFollowGuideEvent;

/**
 * 返信対象のイベントを抽出する。
 * メッセージと初回の友だち追加（ブロック解除・再配信を除く）が対象で、
 * 同一リクエスト内で `webhookEventId` か Reply token が重複するイベントは、最初の1件だけを残す。
 */
function selectReplyEvents(events: unknown[]): ReplyTarget[] {
  const eventIds = new Set<string>();
  const replyTokens = new Set<string>();
  const targets: ReplyTarget[] = [];
  for (const event of events) {
    const parsed = lineMessageEventSchema.safeParse(event);
    const target = parsed.success ? parsed : lineFollowGuideEventSchema.safeParse(event);
    if (!target.success) continue;
    const { webhookEventId, replyToken } = target.data;
    if (!eventIds.has(webhookEventId) && !replyTokens.has(replyToken)) targets.push(target.data);
    eventIds.add(webhookEventId);
    replyTokens.add(replyToken);
  }
  return targets;
}

/** 友だち追加したユーザーの ID を、同一リクエスト内の重複を除いて抽出する。 */
function selectFollowerIds(events: unknown[]): string[] {
  const userIds = new Set<string>();
  for (const event of events) {
    const parsed = lineFollowEventSchema.safeParse(event);
    if (parsed.success) userIds.add(parsed.data.source.userId);
  }
  return [...userIds];
}

/**
 * メニュー文言は送信者を認可して返信し、それ以外や認可されないユーザーには案内する。
 * 例外は D1 のクエリ引数（LINE ユーザー ID）を含み得るため、固定の失敗種別だけを記録する。
 */
async function respond(env: Env, accessToken: string, event: ReplyTarget): Promise<void> {
  try {
    if (event.type === 'follow') {
      // 紐付け前のユーザーにも届くよう、ユーザーの照合はしない
      await sendLineReply(accessToken, event.replyToken, [buildFollowGuideMessage(env.APP_URL)]);
      return;
    }
    if (event.message.type === 'sticker' || !isInstructorMenuText(event.message.text)) {
      await sendLineReply(accessToken, event.replyToken, [{ type: 'text', text: GUIDANCE_TEXT }]);
      return;
    }
    const db = createDb(env.DB);
    const user = await findLineReplyUser(db, event.source.userId);
    if (!user) {
      await sendLineReply(accessToken, event.replyToken, [{ type: 'text', text: GUIDANCE_TEXT }]);
      return;
    }
    // 開始日と時点の表示がずれないよう、時刻は1回だけ確定する
    const messages = await REPLY_BUILDERS[event.message.text](db, user, env, new Date());
    await sendLineReply(accessToken, event.replyToken, messages);
  } catch {
    console.error('[line-webhook] reply failed', { kind: 'processing_error' });
  }
}

/**
 * LINE Messaging API の Webhook の Hono ルート。
 * 署名を検証した受信に空本文の 200 を返す。友だち追加では対象ユーザーに個別リッチメニューを
 * 割り当て、初回の追加には使い方ガイドを返信する。個人トークのテキスト・スタンプにも返信する。
 */
export const lineWebhookRoute = new Hono<{ Bindings: Env }>()
  /** Webhook を受信する（認証は `x-line-signature` ヘッダーの署名） */
  .post('/', async (c) => {
    const signature = c.req.header('x-line-signature');
    if (!signature) {
      throw new HTTPException(401, { message: 'Invalid signature' });
    }
    const channelSecret = c.env.LINE_MESSAGING_CHANNEL_SECRET;
    if (!channelSecret) {
      throw new HTTPException(503, { message: 'LINE webhook is not configured' });
    }
    // 署名は受信したバイト列そのものが対象のため、解析前の本文で検証する
    const body = await c.req.arrayBuffer();
    if (!(await verifySignature(channelSecret, signature, body))) {
      throw new HTTPException(401, { message: 'Invalid signature' });
    }

    const events = parseEvents(body);
    const followerIds = selectFollowerIds(events);
    if (followerIds.length > 0) {
      // 友だち追加前の紐付けをここで反映する
      c.executionCtx.waitUntil(
        Promise.all(followerIds.map((userId) => assignInstructorRichMenu(c.env, userId))),
      );
    }
    const targets = selectReplyEvents(events);
    if (targets.length === 0) return c.body(null, 200);

    const accessToken = c.env.LINE_MESSAGING_CHANNEL_ACCESS_TOKEN;
    if (!accessToken) {
      // 従来どおりメッセージへの返信が必要なときだけ 503 にし、ガイドだけなら割り当てを活かして 200 にする
      if (targets.some((event) => event.type === 'message')) {
        throw new HTTPException(503, { message: 'LINE reply is not configured' });
      }
      return c.body(null, 200);
    }
    // LINE への応答を返信内容の取得と Reply API の完了待ちにしない
    c.executionCtx.waitUntil(
      Promise.all(targets.map((event) => respond(c.env, accessToken, event))),
    );
    return c.body(null, 200);
  });
