/**
 * LIFF ブラウザ内から外部ブラウザを開く（クライアント専用）。
 */

import { useQuery } from '@tanstack/react-query';

import { client } from '@/lib/rpc';

/** 外部ブラウザで URL を開く関数 */
type ExternalBrowserOpener = (url: string) => void;

/**
 * LIFF ブラウザ内の場合だけ SDK を初期化し、外部ブラウザを開く関数を返す。
 *
 * @returns LIFF ブラウザ外では null（通常のリンクで開く）
 * @throws 公開設定の取得か SDK の初期化に失敗した場合
 */
async function prepareExternalBrowserOpener(): Promise<ExternalBrowserOpener | null> {
  const [{ liff }, { default: IsInClientModule }, { default: OpenWindowModule }] =
    await Promise.all([
      import('@line/liff/core'),
      import('@line/liff/is-in-client'),
      import('@line/liff/open-window'),
    ]);
  liff.use(new IsInClientModule());
  // isInClient は初期化前に呼べるため、通常のブラウザでは設定の取得も初期化もしない
  if (!liff.isInClient()) return null;

  const response = await client.api.liff.config.$get();
  if (!response.ok) throw new Error(`LIFF の設定を取得できません (${response.status})`);
  const { liffId } = await response.json();
  liff.use(new OpenWindowModule());
  await liff.init({ liffId });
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
