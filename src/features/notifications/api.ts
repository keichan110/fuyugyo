import {
  and,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';

import { createDb, type Database } from '@/server/db/client';
import { notifications } from '@/server/db/schema';
import { requireAuth, type AuthVariables } from '@/server/middleware/auth';
import type { Env } from '@/server/types';
import { queryParams } from '@/server/validate';

import {
  DEFAULT_NOTIFICATION_LIMIT,
  NOTIFICATION_RETENTION_DAYS,
  notificationInputSchema,
  notificationListQuerySchema,
  type NotificationInput,
  type NotificationType,
} from './schema';

/** 保存条件の指定。 */
export type NotificationSaveOptions = {
  /**
   * 保存可否の SQL 条件。偽なら新規保存も旧通知の置き換え削除も行わない。
   * 副作用がなく、通知テーブルに依存しない業務条件だけを渡す。
   */
  condition?: SQL | undefined;
  /**
   * 古い出来事による上書きを防ぐ、より新しい出来事の `eventKey`。通知ごとに同じユーザーで
   * このキーの通知が存在する場合、置き換え削除も新規保存も行わない。`condition` の有無によらず適用する。
   */
  supersededByEventKey?: string | undefined;
};

/** 指定ユーザーを1文で削除するときの上限。D1 のバインド変数上限（100）に収める。 */
const DELETE_USER_CHUNK_SIZE = 90;

/**
 * 通知を保存するステートメントを通知ごとの組で組み立てる（サーバー専用）。ここでは実行しないため、
 * 呼び出し元が各組を展開して業務更新の操作と同じ `db.batch` に並べ、まとめて確定させる。
 *
 * 組は INSERT 1文で、`replaceKey` がある通知は直前に置き換え用の DELETE を加える。
 * DELETE は同じユーザー・同じ `replaceKey` の別イベントの通知を消す。新イベントの通知が
 * すでに存在する場合は DELETE も行わず、同じイベントの再保存で旧通知を消さない。
 * 同じユーザー・同じ `eventKey` の通知が保存済みなら何もせず、保存済みの内容を上書きしない。
 * この重複防止は通知が保持されている間に限る。置き換えで消えた旧イベントを再送すると
 * 新しい通知を置き換え得るため、生成元は古いイベントを再送しない業務条件を設定すること。
 * `supersededByEventKey` を指定すると、同じユーザーにそのキーの通知が存在する場合は削除も保存も行わない。
 * 宛先が存在しないなど、重複以外の失敗は batch 全体を失敗させる。
 *
 * @param db - Drizzle クライアント
 * @param inputs - 保存する通知（宛先ユーザーごとに1件）
 * @param options - 保存条件。条件が偽ならどの文も何も変えない
 * @returns 通知1件につき1つの組。`inputs` が空なら空配列
 * @throws {z.ZodError} 1件でも入力が不正な場合（ステートメントを組み立てる前に投げる）
 */
export function buildNotificationStatements(
  db: Database,
  inputs: readonly NotificationInput[],
  { condition: businessCondition, supersededByEventKey }: NotificationSaveOptions = {},
): BatchItem<'sqlite'>[][] {
  // D1 の1文あたりの変数上限に達しないよう、複数行 INSERT にせず1通知を1文にする
  return z
    .array(notificationInputSchema)
    .parse(inputs)
    .map((values) => {
      // 業務条件に、通知ごとの「より新しい出来事がまだない」条件を合わせて保存可否とする
      const condition =
        supersededByEventKey === undefined
          ? businessCondition
          : and(
              businessCondition,
              notExists(
                db
                  .select({ one: sql`1` })
                  .from(notifications)
                  .where(
                    and(
                      eq(notifications.userId, values.userId),
                      eq(notifications.eventKey, supersededByEventKey),
                    ),
                  ),
              ),
            );
      const insert =
        condition === undefined
          ? db
              .insert(notifications)
              .values(values)
              .onConflictDoNothing({ target: [notifications.userId, notifications.eventKey] })
          : db
              .insert(notifications)
              .select(
                // 条件が真のときだけ1行を返す、値をバインドした SELECT を元に INSERT する
                db
                  .select({
                    id: sql<string>`${crypto.randomUUID()}`.as('id'),
                    userId: sql<string>`${values.userId}`.as('user_id'),
                    title: sql<string>`${values.title}`.as('title'),
                    body: sql<string>`${values.body}`.as('body'),
                    actionUrl: sql<string | null>`${values.actionUrl}`.as('action_url'),
                    eventKey: sql<string>`${values.eventKey}`.as('event_key'),
                    createdAt: sql<Date>`unixepoch()`.as('created_at'),
                    readAt: sql<Date | null>`NULL`.as('read_at'),
                    type: sql<NotificationType>`${values.type}`.as('type'),
                    replaceKey: sql<string | null>`${values.replaceKey}`.as('replace_key'),
                    expiresAt: sql<Date | null>`${toEpochSeconds(values.expiresAt)}`.as(
                      'expires_at',
                    ),
                  })
                  // FROM 句のない SELECT は組み立てられないため、1行だけの派生表を元にする
                  .from(sql`(SELECT 1)`)
                  .where(condition),
              )
              .onConflictDoNothing({ target: [notifications.userId, notifications.eventKey] });
      if (values.replaceKey === null) return [insert];

      const newEventExists = db
        .select({ one: sql`1` })
        .from(notifications)
        .where(
          and(eq(notifications.userId, values.userId), eq(notifications.eventKey, values.eventKey)),
        );
      const replace = db
        .delete(notifications)
        .where(
          and(
            eq(notifications.userId, values.userId),
            eq(notifications.replaceKey, values.replaceKey),
            ne(notifications.eventKey, values.eventKey),
            notExists(newEventExists),
            condition,
          ),
        );
      return [replace, insert];
    });
}

/** 期限の日時を epoch 秒にする。期限なしは null。 */
function toEpochSeconds(date: Date | null): number | null {
  return date === null ? null : Math.floor(date.getTime() / 1000);
}

/**
 * 指定ユーザー群の、指定した置き換えキーの通知を削除するステートメントを組み立てる（サーバー専用）。
 * 業務更新で通知が不要になったとき、呼び出し元が同じ `db.batch` に加えて確定させる。
 * 宛先は1文につき90件に分割し、D1 のバインド変数上限内に収める。
 *
 * @param db - Drizzle クライアント
 * @param userIds - 削除する通知の宛先ユーザー
 * @param replaceKey - 削除する通知の置き換えキー
 * @param options - 削除時に評価する追加条件
 * @returns 削除のステートメント。宛先が空なら空配列
 */
export function buildNotificationDeletes(
  db: Database,
  userIds: readonly string[],
  replaceKey: string,
  { condition }: Pick<NotificationSaveOptions, 'condition'> = {},
): BatchItem<'sqlite'>[] {
  const deletes: BatchItem<'sqlite'>[] = [];
  for (let index = 0; index < userIds.length; index += DELETE_USER_CHUNK_SIZE) {
    deletes.push(
      db
        .delete(notifications)
        .where(
          and(
            eq(notifications.replaceKey, replaceKey),
            inArray(notifications.userId, userIds.slice(index, index + DELETE_USER_CHUNK_SIZE)),
            condition,
          ),
        ),
    );
  }
  return deletes;
}

/**
 * 保存済み通知の本文とリンクだけを更新するステートメントを組み立てる。既読日時は保持する。
 * 読み込み後に新しい通知へ置き換わっていた場合は、その新しい通知には触れない。
 *
 * @param db - Drizzle クライアント
 * @param id - 読み込んだ通知の ID
 * @param content - 更新する本文とアプリ内リンク
 * @returns 業務更新と同じ batch で実行する更新ステートメント
 */
export function buildNotificationContentUpdate(
  db: Database,
  id: string,
  content: Pick<NotificationInput, 'body' | 'actionUrl'>,
): BatchItem<'sqlite'> {
  return db.update(notifications).set(content).where(eq(notifications.id, id));
}

/**
 * 基準秒の時点で期限が切れていない通知の条件。期限なし、または期限が基準秒より後の通知だけを可視にする。
 * 期限ちょうどの通知は切れているものとして扱う。
 */
function visibleAt(nowSeconds: number): SQL | undefined {
  return or(
    isNull(notifications.expiresAt),
    gt(notifications.expiresAt, new Date(nowSeconds * 1000)),
  );
}

/** 現在の基準秒（epoch 秒）。操作ごとに1回だけ決めて、その操作内の判定をそろえる。 */
function currentEpochSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * 本人の未読通知をすべて既読にする（サーバー専用）。実行時点で未読かつ期限切れでない行だけを単一の UPDATE で更新し、
 * 既読済みの通知の既読日時は変えない。未読が0件でも成功する。
 *
 * @param db - Drizzle クライアント
 * @param userId - 通知の宛先ユーザー ID。認証済みの本人の値を渡す
 * @returns 今回既読にした通知の件数（D1 の変更行数）
 */
export async function markAllNotificationsRead(db: Database, userId: string): Promise<number> {
  const result = await db
    .update(notifications)
    .set({ readAt: sql`unixepoch()` })
    .where(
      and(
        eq(notifications.userId, userId),
        isNull(notifications.readAt),
        visibleAt(currentEpochSeconds()),
      ),
    )
    .run();
  return result.meta.changes;
}

/** 1日の秒数。 */
const DAY_SECONDS = 24 * 60 * 60;

/**
 * 保持期間を過ぎた通知を、既読・未読や宛先によらず削除する（サーバー専用）。
 * 作成日時が D1 の秒精度なので、予定時刻から保持日数前の時刻より厳密に古い行か、
 * 期限が予定時刻以下の行だけを単一の DELETE で消す。ちょうど保持日数前の通知は残す。同じ予定時刻で再実行しても結果は変わらない。
 *
 * @param db - Drizzle クライアント
 * @param now - 基準にする予定時刻
 * @returns 削除した通知の件数（D1 の変更行数）
 */
export async function deleteExpiredNotifications(db: Database, now: Date): Promise<number> {
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const thresholdSeconds = nowSeconds - NOTIFICATION_RETENTION_DAYS * DAY_SECONDS;
  const result = await db
    .delete(notifications)
    .where(
      or(
        lt(notifications.createdAt, new Date(thresholdSeconds * 1000)),
        // 期限なし（NULL）は比較が偽になり対象外
        lte(notifications.expiresAt, new Date(nowSeconds * 1000)),
      ),
    )
    .run();
  return result.meta.changes;
}

/** 一覧の並び順（作成日時・ID の降順）上の位置 */
type NotificationPosition = { createdAt: Date; id: string };

/** 通知一覧の読み取り条件 */
export type NotificationListOptions = {
  /** 返す件数の上限 */
  limit: number;
  /** 未読の通知だけを返すか */
  unreadOnly: boolean;
  /** この位置より後（古い側）の通知を返す。省略すると先頭から返す */
  after?: NotificationPosition | undefined;
};

/** 本人の通知の一覧と未読総数を読むクエリを組み立てる。呼び出し元が1つの batch で実行する。 */
function buildNotificationListQueries(
  db: Database,
  userId: string,
  { limit, unreadOnly, after }: NotificationListOptions,
) {
  // 一覧・未読総数・有無で同じ基準秒を使い、期限の判定をそろえる
  const owned = and(eq(notifications.userId, userId), visibleAt(currentEpochSeconds()));
  const unread = isNull(notifications.readAt);
  // 作成日時が同じ通知は ID の順で続きを判定し、ページの境目で欠落・重複させない
  const afterPosition =
    after &&
    or(
      lt(notifications.createdAt, after.createdAt),
      and(eq(notifications.createdAt, after.createdAt), lt(notifications.id, after.id)),
    );
  return {
    owned,
    list: db
      .select({
        id: notifications.id,
        title: notifications.title,
        body: notifications.body,
        actionUrl: notifications.actionUrl,
        createdAt: notifications.createdAt,
        readAt: notifications.readAt,
      })
      .from(notifications)
      .where(and(owned, unreadOnly ? unread : undefined, afterPosition))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      // 次のページの有無を判定するため、1件多く読む
      .limit(limit + 1),
    unreadTotal: db.select({ value: count() }).from(notifications).where(and(owned, unread)),
  };
}

/** `buildNotificationListQueries` の結果を、上限件数の一覧と未読総数にする。 */
function toNotificationList<Item>(items: Item[], totals: { value: number }[], limit: number) {
  return {
    items: items.slice(0, limit),
    hasNext: items.length > limit,
    unreadCount: totals[0]?.value ?? 0,
  };
}

/**
 * 本人の通知を新しい順（作成日時・ID の降順）に読み、未読の総数を添える（サーバー専用）。
 * 読み取りだけを行い、既読状態は変えない。
 *
 * @param db - Drizzle クライアント
 * @param userId - 通知の宛先ユーザー ID。認証済みの本人の値を渡す
 * @param options - 件数の上限、未読だけにするか、続きを読む位置
 * @returns 上限件数までの通知、続きの有無、ページや条件によらない本人の未読総数
 */
export async function listNotifications(
  db: Database,
  userId: string,
  options: NotificationListOptions,
) {
  const { list, unreadTotal } = buildNotificationListQueries(db, userId, options);
  // 一覧と未読総数が同じ時点の値になるよう、1つの batch で読む
  const [items, totals] = await db.batch([list, unreadTotal]);
  return toNotificationList(items, totals, options.limit);
}

/**
 * 本人の未読通知を新しい順に読み、未読の総数と通知の有無を添える（サーバー専用）。
 * 未読が0件のときに、通知がないのか既読だけなのかを区別するために使う。
 *
 * @param db - Drizzle クライアント
 * @param userId - 通知の宛先ユーザー ID。認証済みの本人の値を渡す
 * @param limit - 返す件数の上限
 * @returns 上限件数までの未読通知、本人の未読総数、既読を含む本人の通知があるか
 */
export async function listUnreadNotifications(db: Database, userId: string, limit: number) {
  const { owned, list, unreadTotal } = buildNotificationListQueries(db, userId, {
    limit,
    unreadOnly: true,
  });
  // 一覧・未読総数・有無が同じ時点の値になるよう、1つの batch で読む
  const [items, totals, existing] = await db.batch([
    list,
    unreadTotal,
    db.select({ id: notifications.id }).from(notifications).where(owned).limit(1),
  ]);
  return { ...toNotificationList(items, totals, limit), hasAny: existing.length > 0 };
}

/** 一覧の並び順上の位置を cursor 文字列にする。 */
function encodeCursor(position: NotificationPosition): string {
  return `${Math.floor(position.createdAt.getTime() / 1000)}_${position.id}`;
}

/** 形式を検証済みの cursor 文字列を、並び順上の位置に戻す。 */
function decodeCursor(cursor: string): NotificationPosition {
  const separator = cursor.indexOf('_');
  return {
    createdAt: new Date(Number(cursor.slice(0, separator)) * 1000),
    id: cursor.slice(separator + 1),
  };
}

/**
 * ログイン中のユーザー本人の通知を、一覧・既読化・一括既読化する Hono ルート。
 * 通知はサーバー内の業務処理だけが作るため、作成の API は持たない。
 */
export const notificationsRoute = new Hono<{ Bindings: Env; Variables: AuthVariables }>()
  /** 本人の通知を新しい順に1ページ分と、未読の総数を返す。 */
  .get('/me', requireAuth, queryParams(notificationListQuerySchema), async (c) => {
    const { limit = DEFAULT_NOTIFICATION_LIMIT, cursor, unreadOnly = false } = c.req.valid('query');
    const { items, hasNext, unreadCount } = await listNotifications(
      createDb(c.env.DB),
      c.get('user').userId,
      { limit, unreadOnly, after: cursor === undefined ? undefined : decodeCursor(cursor) },
    );

    const last = items.at(-1);
    return c.json({
      items,
      nextCursor: hasNext && last ? encodeCursor(last) : null,
      unreadCount,
    });
  })
  /** 本人の未読通知をすべて既読にする。未読が0件でも成功する。 */
  .put('/me/read-all', requireAuth, async (c) => {
    const updatedCount = await markAllNotificationsRead(createDb(c.env.DB), c.get('user').userId);
    return c.json({ updatedCount });
  })
  /** 本人の通知を既読にする。既読済みでも成功し、初めて既読にした日時を保つ。 */
  .put('/:id/read', requireAuth, async (c) => {
    const db = createDb(c.env.DB);
    const [updated] = await db
      .update(notifications)
      .set({ readAt: sql`coalesce(${notifications.readAt}, unixepoch())` })
      .where(
        and(
          eq(notifications.id, c.req.param('id')),
          eq(notifications.userId, c.get('user').userId),
          visibleAt(currentEpochSeconds()),
        ),
      )
      .returning({ id: notifications.id, readAt: notifications.readAt });
    // 他人の通知は存在を知らせないため、存在しない ID と同じ応答にする
    if (!updated) throw new HTTPException(404, { message: 'Notification not found' });
    return c.json(updated);
  });
