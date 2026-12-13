import { useRef, type RefObject } from 'react';

import { useMarkAllNotificationsRead } from '../queries';
import { moveFocusIfLost } from './move-focus';

/**
 * 「すべて既読にする」操作の状態をまとめる。ボタンは `NotificationReadAllButton`、失敗の表示は
 * `NotificationReadAllError` に渡して使う。
 * @param focusAfterReadRef - ボタンが成功で消える場合のフォーカス移動先
 */
export function useReadAll(focusAfterReadRef: RefObject<HTMLElement | null>) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const markAll = useMarkAllNotificationsRead(() => {
    // 他の要素へ移動済みならフォーカスを奪わず、ボタンが消える場合だけ見出しへ戻す
    moveFocusIfLost(focusAfterReadRef.current, buttonRef.current);
  });
  return { buttonRef, markAll };
}

/** `useReadAll` が返す、一括既読の操作状態。 */
export type ReadAllState = ReturnType<typeof useReadAll>;
