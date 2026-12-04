import { z } from 'zod';

/**
 * Webhook 本文の最上位の形。
 * 個々のイベントは未対応の種類が混在するため、ここでは中身を検証しない。
 */
export const lineWebhookBodySchema = z.object({
  events: z.array(z.unknown()),
});

/** 個人トークで受信した返信対象メッセージイベント。 */
export const lineMessageEventSchema = z.object({
  type: z.literal('message'),
  webhookEventId: z.string().min(1),
  replyToken: z.string().min(1),
  deliveryContext: z.object({ isRedelivery: z.literal(false) }),
  source: z.object({ type: z.literal('user'), userId: z.string().min(1) }),
  message: z.discriminatedUnion('type', [
    z.object({ type: z.literal('text'), text: z.string() }),
    z.object({ type: z.literal('sticker') }),
  ]),
});

/** 返信の対象となるメッセージイベント */
export type LineMessageEvent = z.infer<typeof lineMessageEventSchema>;

/**
 * 個人ユーザーの友だち追加（ブロック解除を含む）イベント。
 * 割り当ては何度適用しても同じ結果になるため、再配信かどうかは問わない。
 */
export const lineFollowEventSchema = z.object({
  type: z.literal('follow'),
  source: z.object({ type: z.literal('user'), userId: z.string().min(1) }),
});

/**
 * 初回の友だち追加（ブロック解除と再配信を除く）イベント。
 * 使い方ガイドの返信対象で、Reply token と重複排除用のイベント ID を持つものに限る。
 */
export const lineFollowGuideEventSchema = z.object({
  type: z.literal('follow'),
  webhookEventId: z.string().min(1),
  replyToken: z.string().min(1),
  deliveryContext: z.object({ isRedelivery: z.literal(false) }),
  source: z.object({ type: z.literal('user'), userId: z.string().min(1) }),
  follow: z.object({ isUnblocked: z.literal(false) }),
});

/** 使い方ガイドを返信する友だち追加イベント */
export type LineFollowGuideEvent = z.infer<typeof lineFollowGuideEventSchema>;
