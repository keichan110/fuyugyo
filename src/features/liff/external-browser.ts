/**
 * LIFF ブラウザ内から外部ブラウザを開く（クライアント専用）。
 */

import { useQuery } from '@tanstack/react-query';

import { isLiffInitialized } from './initialize';

/** 外部ブラウザで URL を開く関数 */
type ExternalBrowserOpener = (url: string) => void;

/**
 * 初期化済みの LIFF ブラウザ内で外部ブラウザを開く関数を返す。
 *
 * @returns SDK が初期化済みの LIFF ブラウザ以外では null
 */
async function prepareExternalBrowserOpener(): Promise<ExternalBrowserOpener | null> {
  // リンク発行後に初期化すると二次転送でモーダルが失われるため、起動時の初期化だけを使う。
  if (!isLiffInitialized()) return null;

  const [{ liff }, { default: IsInClientModule }, { default: OpenWindowModule }] =
    await Promise.all([
      import('@line/liff/core'),
      import('@line/liff/is-in-client'),
      import('@line/liff/open-window'),
    ]);
  liff.use(new IsInClientModule());
  // isInClient は初期化前に呼べるため、通常のブラウザでは設定の取得も初期化もしない
  if (!liff.isInClient()) return null;

  liff.use(new OpenWindowModule());
  return (url) => liff.openWindow({ url, external: true });
}

/**
 * 外部ブラウザを開く手段を準備する。クリック時に待たせないよう、リンクを表示する時点で呼ぶ。
 * 準備に失敗した場合は通常のリンクで開けるよう、`data` は undefined のままにする。
 */
export function useExternalBrowserOpener() {
  return useQuery({
    queryKey: ['liff', 'external-browser-opener'],
    queryFn: prepareExternalBrowserOpener,
    staleTime: Infinity,
    retry: false,
  });
}
