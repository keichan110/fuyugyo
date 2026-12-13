import {
  infiniteQueryOptions,
  mutationOptions,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';

import { useMe } from '@/features/auth/queries';
import { client } from '@/lib/rpc';

import {
  notificationListResponseSchema,
  notificationReadAllResponseSchema,
  notificationReadResponseSchema,
  type Notification,
} from './schema';

/** お知らせ関連のクエリキー。 */
export const NOTIFICATIONS_QUERY_KEY: readonly string[] = ['notifications'];

/** トップに表示する未読のお知らせの上限。 */
const UNREAD_PREVIEW_LIMIT = 5;

/** 履歴で1回に読み込む件数。 */
const HISTORY_PAGE_SIZE = 20;

/** トップの受信箱に表示する内容。 */
export type NotificationSummary = {
  /** 未読のお知らせ（新しい順の先頭のみ） */
  items: Notification[];
  /** 本人の未読総数 */
  unreadCount: number;
  /** 既読を含め、お知らせが1件以上あるか */
  hasHistory: boolean;
};

/** 本人のお知らせを1ページ分取得する。 */
async function fetchNotificationPage(query: {
  limit: number;
  cursor?: string;
  unreadOnly?: boolean;
}) {
  const res = await client.api.notifications.me.$get({ query });
  if (!res.ok) {
    throw new Error('お知らせの取得に失敗しました');
  }
  return notificationListResponseSchema.parse(await res.json());
}

/**
 * トップ向けに、未読の先頭と未読総数を取得する。
 * 未読がないときは、全件を1件だけ取得して履歴の有無を確かめる。
 */
async function fetchNotificationSummary(): Promise<NotificationSummary> {
  const unread = await fetchNotificationPage({
    limit: UNREAD_PREVIEW_LIMIT,
    unreadOnly: true,
  });
  const hasHistory =
    unread.unreadCount > 0 || (await fetchNotificationPage({ limit: 1 })).items.length > 0;
  return { items: unread.items, unreadCount: unread.unreadCount, hasHistory };
}

/**
 * トップの受信箱の query 設定を認証主体ごとに返す。
 * @param userId - 現在ログイン中の User ID。未確定の間は取得しない
 */
export function notificationSummaryQueryOptions(userId: string | undefined) {
  return queryOptions({
    queryKey: [...NOTIFICATIONS_QUERY_KEY, userId ?? '', 'unread'],
    queryFn: fetchNotificationSummary,
    enabled: !!userId,
    // お知らせはサーバー側の操作で増えるため、再訪のたびに取り直す
    staleTime: 0,
  });
}

/**
 * 既読を含む履歴の query 設定を認証主体ごとに返す。次のページは API の cursor で続きから取得する。
 * @param userId - 現在ログイン中の User ID。未確定の間は取得しない
 */
export function notificationHistoryQueryOptions(userId: string | undefined) {
  return infiniteQueryOptions({
    queryKey: [...NOTIFICATIONS_QUERY_KEY, userId ?? '', 'history'],
    queryFn: ({ pageParam }) =>
      fetchNotificationPage({
        limit: HISTORY_PAGE_SIZE,
        // 先頭ページは cursor を持たない
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: '',
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    enabled: !!userId,
    // お知らせはサーバー側の操作で増えるため、再訪のたびに取り直す
    staleTime: 0,
  });
}

/** 既読にしようとしたお知らせが、すでに存在しなかった（削除済みなど）ことを表す。 */
class NotificationGoneError extends Error {}

/**
 * お知らせの取得を中断してから取り直し、履歴・受信箱・ヘッダーの表示をそろえる。
 * 既読化より前に始めた取得の結果で未読に戻らないよう、先に中断する。
 */
async function refreshNotifications(queryClient: QueryClient) {
  await queryClient.cancelQueries({ queryKey: NOTIFICATIONS_QUERY_KEY });
  await queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_QUERY_KEY });
}

/**
 * お知らせを既読にする mutation 設定を返す。成功後は履歴・受信箱・ヘッダーをまとめて取り直す。
 * 後処理は mutation 側に持つため、既読にした操作で画面が切り替わっても最後まで実行される。
 * 対象がすでに存在しない（404）場合も取り直し、消えたお知らせを一覧から除く。
 * @param queryClient - 再取得の対象を持つ QueryClient
 * @param onRead - サーバーで既読になった直後（再取得の前）に呼ぶ処理
 * @param onGone - 対象がすでに存在しなかった場合に、再取得の前に呼ぶ処理
 */
export function markNotificationReadMutationOptions(
  queryClient: QueryClient,
  onRead?: () => void,
  onGone?: () => void,
) {
  return mutationOptions({
    mutationFn: async (id: string) => {
      const res = await client.api.notifications[':id'].read.$put({ param: { id } });
      if (res.status === 404) {
        throw new NotificationGoneError('お知らせが見つかりませんでした');
      }
      if (!res.ok) {
        throw new Error('お知らせを既読にできませんでした');
      }
      return notificationReadResponseSchema.parse(await res.json());
    },
    onSuccess: async () => {
      onRead?.();
      await refreshNotifications(queryClient);
    },
    onError: async (error) => {
      if (error instanceof NotificationGoneError) {
        onGone?.();
        await refreshNotifications(queryClient);
      }
    },
  });
}

/**
 * 本人の未読のお知らせをすべて既読にする mutation 設定を返す。成功後は履歴・受信箱・ヘッダーをまとめて取り直す。
 * @param queryClient - 再取得の対象を持つ QueryClient
 * @param onRead - サーバーで既読になった直後（再取得の前）に呼ぶ処理
 */
export function markAllNotificationsReadMutationOptions(
  queryClient: QueryClient,
  onRead?: () => void,
) {
  return mutationOptions({
    mutationFn: async () => {
      const res = await client.api.notifications.me['read-all'].$put();
      if (!res.ok) {
        throw new Error('お知らせをすべて既読にできませんでした');
      }
      return notificationReadAllResponseSchema.parse(await res.json());
    },
    onSuccess: async () => {
      onRead?.();
      await refreshNotifications(queryClient);
    },
  });
}

/** 本人の未読のお知らせ（先頭と総数）を取得する。 */
export function useNotificationSummary() {
  const userId = useMe().data?.id;
  return useQuery(notificationSummaryQueryOptions(userId));
}

/** 本人のお知らせの履歴を、ページを追加しながら取得する。 */
export function useNotificationHistory() {
  const userId = useMe().data?.id;
  return useInfiniteQuery(notificationHistoryQueryOptions(userId));
}

/**
 * 本人のお知らせ1件を既読にする。
 * @param onRead - サーバーで既読になった直後（再取得の前）に呼ぶ処理
 * @param onGone - 対象がすでに存在しなかった場合に、再取得の前に呼ぶ処理
 */
export function useMarkNotificationRead(onRead?: () => void, onGone?: () => void) {
  const queryClient = useQueryClient();
  return useMutation(markNotificationReadMutationOptions(queryClient, onRead, onGone));
}

/**
 * 本人の未読のお知らせをすべて既読にする。
 * @param onRead - サーバーで既読になった直後（再取得の前）に呼ぶ処理
 */
export function useMarkAllNotificationsRead(onRead?: () => void) {
  const queryClient = useQueryClient();
  return useMutation(markAllNotificationsReadMutationOptions(queryClient, onRead));
}
