import { AppButton } from '@/components/AppButton';

import { NotificationErrorAlert } from './NotificationErrorAlert';
import type { ReadAllState } from './use-read-all';

/** 全未読を既読にするボタン。送信中は重複して押せない。 */
export function NotificationReadAllButton({ state }: { state: ReadAllState }) {
  return (
    <AppButton
      ref={state.buttonRef}
      intent="secondary"
      size="xs"
      loading={state.markAll.isPending}
      onClick={() => state.markAll.mutate()}
    >
      すべて既読にする
    </AppButton>
  );
}

/** 一括既読の失敗を画面内に表示し、再試行できるようにする。失敗していなければ何も出さない。 */
export function NotificationReadAllError({ state }: { state: ReadAllState }) {
  if (!state.markAll.isError) return null;
  return (
    <NotificationErrorAlert
      message="すべて既読にできませんでした"
      onRetry={() => state.markAll.mutate()}
      retrying={state.markAll.isPending}
      restoreFocus
    />
  );
}
