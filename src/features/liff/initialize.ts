/**
 * LIFF URL から開いた画面の初期化（クライアント専用）。
 *
 * LIFF URL の追加情報（パス・クエリ）は、一次転送では `liff.state` に入り、
 * `liff.init()` が二次転送で本来の URL に復元する。ルーターや解析ツールが先に URL を扱うと
 * 追加情報が失われ得るため、アプリ本体を読み込む前に呼び出す。
 */

import { client } from '@/lib/rpc';

/** 二次転送後の画面でも初期化するために、タブ単位で残す印 */
const PENDING_KEY = 'fuyugyo:liff-init-pending';

let initialized = false;

/** 現在のページで LIFF SDK の初期化が完了したかを返す。 */
export function isLiffInitialized(): boolean {
  return initialized;
}

/** ストレージを利用できない環境では、印がないものとして扱う */
function readPending(): boolean {
  try {
    return window.sessionStorage.getItem(PENDING_KEY) !== null;
  } catch {
    return false;
  }
}

/** 印を保存または削除する。失敗しても初期化は続ける */
function writePending(pending: boolean): void {
  try {
    if (pending) window.sessionStorage.setItem(PENDING_KEY, '1');
    else window.sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // ストレージを利用できなくても、この画面の初期化は行う
  }
}

/**
 * LIFF の転送中の画面だけ、SDK を遅延ロードして初期化する。通常のアクセスでは何もしない。
 * 失敗した場合は印を残し、再読み込みで再試行できるようにする。
 *
 * @throws 公開設定の取得か SDK の初期化に失敗した場合
 */
export async function initializeLiffIfNeeded(): Promise<void> {
  const isPrimaryRedirect = new URLSearchParams(window.location.search).has('liff.state');
  if (!isPrimaryRedirect && !readPending()) return;
  writePending(true);

  const response = await client.api.liff.config.$get();
  if (!response.ok) throw new Error(`LIFF の設定を取得できません (${response.status})`);
  const { liffId } = await response.json();
  const { liff } = await import('@line/liff/core');
  // 二次転送が必要な場合、この Promise は解決せずにページが遷移する
  await liff.init({ liffId });
  initialized = true;
  writePending(false);
}
