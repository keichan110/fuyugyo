/**
 * キューで完了できなかった依頼の通知（サーバー専用）。
 *
 * どのキューの依頼も1つの失敗専用キューに集める。依頼の本文は利用者の識別子を含み得るため、
 * 固定の種別と件数だけを扱う。
 */

import type { MessageBatch } from '@cloudflare/workers-types';
import { captureException } from '@sentry/cloudflare';
import { z } from 'zod';

/** 処理を完了できなかった依頼が移る共通のキュー。wrangler.toml の設定と一致させる */
export const DEAD_LETTER_QUEUE = 'fuyugyo-failed';

/** 依頼の本文に付ける固定の種別。通知してよい値はここに挙げたものだけ */
export const QUEUE_MESSAGE_TYPES = {
  weeklySchedulePrepare: 'weekly-line-schedule.prepare',
  weeklyScheduleSend: 'weekly-line-schedule.send',
} as const;

/** 本文は読み捨てるため、種別だけを検査する */
const typedMessageSchema = z.object({ type: z.enum(QUEUE_MESSAGE_TYPES) });

/**
 * 失敗専用キューの依頼を種別ごとに数えて通知し、すべて破棄する。
 * 種別がない依頼や未登録の種別は `unknown` にまとめる。
 *
 * @param batch - 失敗専用キューから受け取った依頼
 */
export function handleDeadLetterQueue(batch: MessageBatch): void {
  const counts = new Map<string, number>();
  for (const { body } of batch.messages) {
    const parsed = typedMessageSchema.safeParse(body);
    const messageType = parsed.success ? parsed.data.type : 'unknown';
    counts.set(messageType, (counts.get(messageType) ?? 0) + 1);
  }
  for (const [messageType, messageCount] of counts) {
    console.error('[queue] dead letter', { messageType, messageCount });
    captureException(new Error(`Operation failed: queue.dead-letter (${messageType})`), {
      tags: { endpoint: 'queue.dead-letter', failureKind: 'dead_letter', messageType },
      extra: { messageCount },
      fingerprint: ['queue-dead-letter', messageType],
    });
  }
  batch.ackAll();
}

/**
 * 処理先のないキューの依頼を、固定の理由と件数だけで通知して破棄する。
 *
 * @param batch - 処理先のないキューから受け取った依頼
 */
export function handleUnknownQueue(batch: MessageBatch): void {
  const messageCount = batch.messages.length;
  console.error('[queue] unknown queue', { messageCount });
  captureException(new Error('Operation failed: queue.router (unknown_queue)'), {
    tags: { endpoint: 'queue.router', failureKind: 'unknown_queue' },
    extra: { messageCount },
  });
  batch.ackAll();
}
