import { Fragment, useRef, useState } from 'react';

import { Divider, Group, Paper, Stack, Text, Title } from '@mantine/core';

import { AppButton } from '@/components/AppButton';

import { useNotificationHistory } from '../queries';
import { NOTIFICATION_RETENTION_DAYS } from '../schema';
import { NotificationErrorAlert } from './NotificationErrorAlert';
import { NotificationItem } from './NotificationItem';
import { NotificationReadAllButton, NotificationReadAllError } from './NotificationReadAllButton';
import { useReadAll } from './use-read-all';

/** 既読を含む本人のお知らせを新しい順に表示し、続きを追加で読み込む。 */
export function NotificationHistory() {
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** 利用者が追加読み込みを依頼したページの番号 */
  const [requestedPageIndex, setRequestedPageIndex] = useState<number | null>(null);
  const {
    data,
    isError,
    isFetching,
    isFetchingNextPage,
    isFetchNextPageError,
    hasNextPage,
    fetchNextPage,
    refetch,
  } = useNotificationHistory();
  const readAll = useReadAll(headingRef);
  const pages = data?.pages ?? [];
  // 未読総数はページによらない本人の値なので、先頭ページのものを使う
  const unreadCount = pages[0]?.unreadCount ?? 0;
  // 取り直しでお知らせが隣のページへ移っても行の状態を保てるよう、1つの並びにまとめる
  const rows = pages.flatMap((page, pageIndex) =>
    page.items.map((notification, itemIndex) => ({
      notification,
      startsRequestedPage: pageIndex === requestedPageIndex && itemIndex === 0,
    })),
  );
  // 続きの取得の失敗は取得済みの行の下に表示し、一覧全体の失敗とは分ける。
  // その失敗の後に取り直している間は両者を区別できないため、一覧全体の失敗として扱わない
  const isListError = isError && !isFetchNextPageError && !(isFetching && hasNextPage);
  // 一覧の取得に失敗している間は、古い件数を根拠に一括操作を出さない
  const showReadAll = !isListError && unreadCount > 0;

  const loadMore = () => {
    setRequestedPageIndex(pages.length);
    void fetchNextPage();
  };

  const retry = () => {
    // 再試行ボタンは結果によって消えるため、先に見出しへ移す
    headingRef.current?.focus({ preventScroll: true });
    void refetch();
  };

  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Group justify="space-between" gap="xs">
          <Title order={2} ref={headingRef} tabIndex={-1}>
            お知らせ
          </Title>
          {showReadAll && <NotificationReadAllButton state={readAll} />}
        </Group>
        <Text size="sm" c="dimmed">
          お知らせは作成から{NOTIFICATION_RETENTION_DAYS}日を過ぎると削除されます
        </Text>
      </Stack>

      <NotificationReadAllError state={readAll} />

      {isListError && (
        <NotificationErrorAlert
          message="お知らせを取得できませんでした"
          onRetry={retry}
          retrying={isFetching}
        />
      )}

      {!data && !isError && (
        <Text role="status" size="sm" c="dimmed">
          お知らせを読み込み中
        </Text>
      )}

      {/* 取得に失敗している間は、古い結果を根拠に「ない」と表示しない */}
      {data && !isError && rows.length === 0 && (
        <Text size="sm" c="dimmed">
          お知らせはありません
        </Text>
      )}

      {rows.length > 0 && (
        <Paper withBorder radius="md" style={{ overflow: 'hidden' }}>
          {rows.map(({ notification, startsRequestedPage }, index) => (
            <Fragment key={notification.id}>
              {index > 0 && <Divider />}
              <NotificationItem
                notification={notification}
                focusAfterGoneRef={headingRef}
                focusOnMount={startsRequestedPage}
              />
            </Fragment>
          ))}
        </Paper>
      )}

      {isFetchNextPageError ? (
        <NotificationErrorAlert
          message="続きのお知らせを取得できませんでした"
          onRetry={loadMore}
          retrying={isFetching}
          restoreFocus
        />
      ) : hasNextPage ? (
        <AppButton
          intent="secondary"
          loading={isFetchingNextPage}
          // 再取得中に押すと再取得が中断され、古いページが残るため待たせる
          disabled={isFetching}
          onClick={loadMore}
        >
          もっと見る
        </AppButton>
      ) : null}
    </Stack>
  );
}
