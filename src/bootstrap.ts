import { z } from 'zod';

import { initializeLiffIfNeeded } from './features/liff/initialize';

// ビルド後もスキーマの初期化に先行するよう、Zod を設定してから SPA を読み込む。
z.config({ jitless: true });

/** 起動に失敗したことと再読み込みの手段を、SPA を使わずに表示する。 */
function showStartupError(text: string): void {
  const root = document.getElementById('root');
  if (!root) {
    return;
  }

  const message = document.createElement('p');
  message.setAttribute('role', 'alert');
  message.textContent = text;

  const reload = document.createElement('button');
  reload.type = 'button';
  reload.textContent = '再読み込み';
  reload.addEventListener('click', () => window.location.reload());

  root.replaceChildren(message, reload);
}

// LIFF の初期化は、URL を扱うルーターと Sentry より前に終える。
// 失敗した場合は指定日が失われた状態でログインへ進まないよう、SPA を読み込まない。
void initializeLiffIfNeeded().then(
  () =>
    import('./main').catch((error: unknown) => {
      console.error('アプリの起動に失敗しました', error);
      showStartupError('アプリを表示できませんでした。ページを再読み込みしてください。');
    }),
  () => {
    // 例外は URL の認証情報を含み得るため、内容を記録しない
    console.error('LIFF の初期化に失敗しました');
    showStartupError('LINEから画面を開けませんでした。再読み込みしてもう一度お試しください。');
  },
);
