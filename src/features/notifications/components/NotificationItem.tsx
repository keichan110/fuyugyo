import { useEffect, useId, useRef, type MouseEvent, type RefObject } from 'react';

import { Box, Group, Stack, Text, Title, VisuallyHidden } from '@mantine/core';
import { useRouter } from '@tanstack/react-router';

import { formatDateTimeJst } from '@/features/invitations/lib';

import { useMarkNotificationRead } from '../queries';
import type { Notification } from '../schema';
import { moveFocusIfLost } from './move-focus';
import { NotificationErrorAlert } from './NotificationErrorAlert';
import classes from './NotificationItem.module.css';

type NotificationItemProps = {
  /** 表示するお知らせ */
  notification: Notification;
  /** 既読にした後のフォーカス移動先。行が一覧から消える場合に指定し、省略時はこの行へ移す */
  focusAfterReadRef?: RefObject<HTMLElement | null>;
  /** 既読にしようとした行がすでに存在せず、一覧から消える場合のフォーカス移動先（見出しなど） */
  focusAfterGoneRef?: RefObject<HTMLElement | null>;
  /** 追加読み込みで現れた先頭の行として、フォーカスを受け取るかどうか */
  focusOnMount?: boolean;
};

/** 同じタブでの通常のクリック・タップ・キーボード操作か（修飾キー付きは除く。中クリックは click にならない） */
function isPlainActivation(event: MouseEvent<HTMLElement>): boolean {
  return (
    event.button === 0 &&
    !event.defaultPrevented &&
    !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
  );
}

/**
 * トップと履歴で共有するお知らせ1件の行。
 * 行を開く操作（リンクの遷移、またはリンクなしの未読のボタン）で未読を既読にする。表示しただけでは既読にしない。
 * リンクの場合は既読化の結果を待たずに遷移する。
 */
export function NotificationItem({
  notification,
  focusAfterReadRef,
  focusAfterGoneRef,
  focusOnMount = false,
}: NotificationItemProps) {
  const router = useRouter();
  const titleId = useId();
  const statusId = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  const markRead = useMarkNotificationRead(
    () => {
      // 既読にしたボタンはこの後に消えるため、移動先を確保しておく
      moveFocusIfLost(focusAfterReadRef?.current ?? rowRef.current, rowRef.current);
    },
    () => {
      // 行ごと一覧から消えるため、残り続ける見出しなどへ移す。行にフォーカスがない場合は奪わない
      moveFocusIfLost(focusAfterGoneRef?.current ?? null, rowRef.current);
    },
  );
  const unread = notification.readAt === null;
  const { actionUrl } = notification;

  useEffect(() => {
    if (focusOnMount) {
      moveFocusIfLost(rowRef.current);
    }
  }, [focusOnMount]);

  const markAsRead = () => markRead.mutate(notification.id);

  const handleLinkClick = (event: MouseEvent<HTMLAnchorElement>) => {
    // 修飾キー付き・中クリックなど別タブで開く操作は、ブラウザ既定の動作に任せて既読にしない
    if (!isPlainActivation(event) || actionUrl === null) return;
    event.preventDefault();
    // 既読化の結果は待たずに遷移する。後処理は mutation 側にあり、遷移後も続く
    if (unread) markAsRead();
    router.history.push(actionUrl);
  };

  // 見出し自身を参照すると循環するため、件名だけを包む要素に id を付けて名前に使う
  const title = <span id={titleId}>{notification.title}</span>;

  // 未読の操作は、件名と未読であることをアクセシブルネームにする
  const targetLabel = unread ? `${titleId} ${statusId}` : undefined;

  return (
    <Box
      component="article"
      ref={rowRef}
      aria-labelledby={titleId}
      tabIndex={-1}
      px="md"
      py="sm"
      className={classes.row}
    >
      <Stack gap={4}>
        <Group gap="xs" wrap="nowrap" align="flex-start">
          {unread && <span className={classes.dot} aria-hidden />}
          <Title
            order={3}
            size="h5"
            fw={unread ? 700 : 500}
            {...(unread ? {} : { c: 'dimmed' })}
            style={{ overflowWrap: 'anywhere', minWidth: 0 }}
          >
            {actionUrl ? (
              <a
                href={actionUrl}
                className={classes.target}
                aria-labelledby={targetLabel}
                onClick={handleLinkClick}
              >
                {title}
              </a>
            ) : unread ? (
              <button
                type="button"
                className={classes.target}
                aria-labelledby={targetLabel}
                aria-busy={markRead.isPending}
                onClick={markAsRead}
              >
                {title}
              </button>
            ) : (
              title
            )}
          </Title>
        </Group>
        {/* 操作の名前から参照するだけにし、単独では読み上げない */}
        {unread && (
          <VisuallyHidden id={statusId} aria-hidden>
            未読
          </VisuallyHidden>
        )}
        <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {notification.body}
        </Text>
        <Text size="xs" c="dimmed">
          <time dateTime={notification.createdAt}>
            {formatDateTimeJst(new Date(notification.createdAt))}
          </time>
        </Text>

        {unread && markRead.isError && (
          <Box className={classes.above}>
            <NotificationErrorAlert
              message="既読にできませんでした"
              onRetry={markAsRead}
              retrying={markRead.isPending}
              restoreFocus
            />
          </Box>
        )}
      </Stack>
    </Box>
  );
}
