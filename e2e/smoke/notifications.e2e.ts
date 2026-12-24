import { createClient } from '@libsql/client';
import type { Locator, Page, Route } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/libsql';

import { getLocalD1Path } from '../../scripts/lib/get-local-d1-path.ts';
import { notifications } from '../../src/server/db/schema.ts';
import { E2E_FIXED_NOW, E2E_PERSIST_DIR } from '../env.ts';
import { authStatePath } from '../fixtures/auth-state.ts';
import {
  notificationTitle,
  OTHER_USER_NOTIFICATION_TITLE,
  readShiftRelatedRecords,
  resetNotifications,
  resetPublicationDraft,
} from '../fixtures/business-data.ts';
import { BUSINESS_DATE } from '../fixtures/business-date.ts';
import { blockExternalRequests } from '../fixtures/network.ts';
import { expect, test } from '../fixtures/test.ts';

/**
 * 公開トグルは「公開」の文字の位置を押す。
 * WebKit では透明な input が全体に広がり、中央がスイッチとの境目に当たるとクリックできないため。
 */
const ON_PUBLICATION_LABEL = { position: { x: 8, y: 10 } };

const isListRequest = (url: URL) => url.pathname === '/api/notifications/me';
const isNextPageRequest = (url: URL) => isListRequest(url) && url.searchParams.has('cursor');
const isReadRequest = (url: URL) => /^\/api\/notifications\/[^/]+\/read$/.test(url.pathname);
const isReadAllRequest = (url: URL) => url.pathname === '/api/notifications/me/read-all';

/** 新しい順の番号の範囲を、件名の並びにする。 */
const titles = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => notificationTitle(from + index));

/** 画面を開いた後に削除された状況を作るため、件名を指定してお知らせを1件消す。 */
const deleteNotificationByTitle = async (title: string) => {
  const client = createClient({ url: `file:${getLocalD1Path(E2E_PERSIST_DIR)}` });
  try {
    await drizzle(client).delete(notifications).where(eq(notifications.title, title));
  } finally {
    await client.close();
  }
};

const inboxOf = (page: Page) => page.getByRole('region', { name: 'お知らせ', exact: true });
const rowOf = (scope: Locator, number: number) =>
  scope.getByRole('article', { name: notificationTitle(number), exact: true });
const rowHeadingsOf = (scope: Locator) => scope.getByRole('heading', { level: 3 });
/** 未読の行の操作。アクセシブルネームに件名と「未読」を含む。リンクなしはボタン、リンクありはリンク。 */
const unreadButtonOf = (scope: Locator, number: number) =>
  scope.getByRole('button', { name: `${notificationTitle(number)} 未読`, exact: true });
const unreadLinkOf = (scope: Locator, number: number) =>
  scope.getByRole('link', { name: `${notificationTitle(number)} 未読`, exact: true });
/** 未読として操作できる行の数を数えるための名前の判定 */
const UNREAD_NAME = /未読$/;
const readAllButtonOf = (scope: Locator) =>
  scope.getByRole('button', { name: 'すべて既読にする', exact: true });
const retryButtonOf = (scope: Locator) =>
  scope.getByRole('button', { name: '再試行', exact: true });
const moreButtonOf = (scope: Locator) =>
  scope.getByRole('button', { name: 'もっと見る', exact: true });

/** 失敗させる間だけ API をエラー応答にし、それ以外は実際の API へ通す。 */
const failWhile = (isFailing: () => boolean) => async (route: Route) => {
  if (isFailing()) await route.fulfill({ status: 500, json: { message: 'E2E障害' } });
  else await route.fallback();
};

/** テストが開くまで通信を止めておくための待ち合わせを作る。 */
function createGate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

test.describe('お知らせの受信箱', () => {
  test.use({ storageState: authStatePath('member') });
  test.beforeEach(async () => resetNotifications());

  test(
    'トップは本人の未読5件と未読総数を示し、履歴は20件ずつ表示する',
    { tag: '@smoke' },
    async ({ page }) => {
      await page.goto('/');
      const inbox = inboxOf(page);
      await expect(rowHeadingsOf(inbox)).toHaveText(titles(1, 5));
      await expect(inbox.getByText('未読 7件', { exact: true })).toBeVisible();
      await expect(page.getByText(OTHER_USER_NOTIFICATION_TITLE)).toHaveCount(0);

      await inbox.getByRole('link', { name: 'すべて見る', exact: true }).click();
      await expect(page).toHaveURL('/notifications');
      const history = page.getByRole('main');
      await expect(rowHeadingsOf(history)).toHaveText(titles(1, 20));
      await expect(rowOf(history, 1)).toContainText('2026/01/14 09:00');
      await expect(unreadLinkOf(history, 1)).toBeVisible();
      await expect(unreadButtonOf(history, 7)).toHaveCount(0);
      await expect(
        history.getByText('お知らせは作成から90日を過ぎると削除されます', { exact: true }),
      ).toBeVisible();

      await moreButtonOf(history).press('Enter');
      await expect(rowHeadingsOf(history)).toHaveText(titles(1, 25));
      // 押したボタンが消えても、追加された先頭の行から読み進められる
      await expect(rowOf(history, 21)).toBeFocused();
      await expect(moreButtonOf(history)).toHaveCount(0);
      await expect(page.getByText(OTHER_USER_NOTIFICATION_TITLE)).toHaveCount(0);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(0);
    },
  );

  test(
    '行を開くと既読になり、遷移後も保存され、既読の再操作では既読 API を呼ばない',
    { tag: '@smoke' },
    async ({ page, browser }) => {
      const readRequests: string[] = [];
      page.on('request', (request) => {
        if (isReadRequest(new URL(request.url()))) readRequests.push(request.url());
      });
      const recordsBefore = await readShiftRelatedRecords();

      await page.goto('/');
      const inbox = inboxOf(page);
      // 表示しただけでは既読にならない
      await expect(inbox.getByText('未読 7件', { exact: true })).toBeVisible();
      expect(readRequests).toEqual([]);

      const readResponse = page.waitForResponse(
        (response) => isReadRequest(new URL(response.url())) && response.status() === 200,
      );
      await unreadLinkOf(inbox, 1).press('Enter');
      await expect(page.getByRole('heading', { name: 'シフト表', exact: true })).toBeVisible();
      await readResponse;
      expect(readRequests).toHaveLength(1);

      await page.goto('/notifications');
      const history = page.getByRole('main');
      const readLink = history.getByRole('link', { name: notificationTitle(1), exact: true });
      await expect(readLink).toBeVisible();
      await expect(unreadLinkOf(history, 1)).toHaveCount(0);

      // 既読のリンクを再度開いても、既読 API は呼ばない
      readRequests.length = 0;
      await readLink.click();
      await expect(page.getByRole('heading', { name: 'シフト表', exact: true })).toBeVisible();
      expect(readRequests).toEqual([]);

      // リンクなしの未読は、操作すると既読になる
      await page.goto('/');
      await unreadButtonOf(inbox, 2).press('Enter');
      await expect(rowHeadingsOf(inbox)).toHaveText([...titles(3, 6), notificationTitle(22)]);
      await expect(inbox.getByText('未読 5件', { exact: true })).toBeVisible();
      await expect(inbox.getByRole('heading', { name: 'お知らせ', exact: true })).toBeFocused();

      await inbox.getByRole('link', { name: 'すべて見る', exact: true }).click();
      // リンクなしの既読は静的な行になり、既読にしてもフォーカスは同じ行に残る
      await expect(rowOf(history, 2)).toBeVisible();
      await expect(unreadButtonOf(history, 2)).toHaveCount(0);
      await unreadButtonOf(history, 3).press('Enter');
      await expect(unreadButtonOf(history, 3)).toHaveCount(0);
      await expect(rowOf(history, 3)).toBeFocused();

      // 2ページ目を既読にしても、読み込み済みの行は残る
      await moreButtonOf(history).click();
      await unreadButtonOf(history, 22).press('Enter');
      await expect(unreadButtonOf(history, 22)).toHaveCount(0);
      await expect(rowOf(history, 22)).toBeFocused();
      await expect(rowHeadingsOf(history)).toHaveText(titles(1, 25));

      await page.reload();
      await expect(unreadButtonOf(history, 3)).toHaveCount(0);

      // 再ログインに相当する、認証情報だけを読み込んだ新しいブラウザーで保存結果を確かめる
      const relogin = await browser.newContext({ storageState: authStatePath('member') });
      try {
        await blockExternalRequests(relogin);
        const reloginPage = await relogin.newPage();
        await reloginPage.clock.setFixedTime(E2E_FIXED_NOW);
        await reloginPage.goto('/notifications');
        const reloginHistory = reloginPage.getByRole('main');
        await expect(rowOf(reloginHistory, 1)).toBeVisible();
        await expect(reloginHistory.getByRole('button', { name: UNREAD_NAME })).toHaveCount(3);
        await reloginPage.goto('/');
        await expect(inboxOf(reloginPage).getByText('未読 3件', { exact: true })).toBeVisible();
      } finally {
        await relogin.close();
      }
      expect(await readShiftRelatedRecords()).toEqual(recordsBefore);
    },
  );

  test(
    '既読にしようとした行がすでに削除されていれば、一覧から除いて見出しへフォーカスを移す',
    { tag: '@smoke' },
    async ({ page }) => {
      await page.goto('/');
      const inbox = inboxOf(page);
      await expect(rowOf(inbox, 2)).toBeVisible();
      await deleteNotificationByTitle(notificationTitle(2));
      await unreadButtonOf(inbox, 2).press('Enter');
      await expect(rowOf(inbox, 2)).toHaveCount(0);
      await expect(inbox.getByRole('heading', { name: 'お知らせ', exact: true })).toBeFocused();

      // 取得済みの結果が残らないよう、履歴は読み込み直してから削除する
      await page.goto('/notifications');
      const history = page.getByRole('main');
      await expect(rowOf(history, 3)).toBeVisible();
      await deleteNotificationByTitle(notificationTitle(3));
      await unreadButtonOf(history, 3).press('Enter');
      await expect(rowOf(history, 3)).toHaveCount(0);
      await expect(history.getByRole('heading', { name: 'お知らせ', exact: true })).toBeFocused();
    },
  );

  test(
    '未読のリンクを別タブで開く操作では、元のタブから既読にしない',
    { tag: '@smoke' },
    async ({ page, context }) => {
      const readRequests: string[] = [];
      page.on('request', (request) => {
        if (isReadRequest(new URL(request.url()))) readRequests.push(request.url());
      });
      await page.goto('/');
      const inbox = inboxOf(page);
      const opened = context.waitForEvent('page');
      await unreadLinkOf(inbox, 1).click({ modifiers: ['ControlOrMeta'] });
      await (await opened).close();

      expect(readRequests).toEqual([]);
      await expect(page).toHaveURL('/');
      await expect(unreadLinkOf(inbox, 1)).toBeVisible();
      await expect(inbox.getByText('未読 7件', { exact: true })).toBeVisible();
    },
  );

  test(
    '受信箱の一括既読は全未読を対象にし、ヘッダーと0件表示へ反映する',
    { tag: '@smoke' },
    async ({ page }) => {
      await page.goto('/');
      const inbox = inboxOf(page);
      await expect(page.getByRole('link', { name: 'お知らせ（未読7件）' })).toBeVisible();

      await readAllButtonOf(inbox).press('Enter');
      await expect(inbox.getByText('未読のお知らせはありません', { exact: true })).toBeVisible();
      await expect(readAllButtonOf(inbox)).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'お知らせ', exact: true })).toBeVisible();
      await expect(inbox.getByRole('heading', { name: 'お知らせ', exact: true })).toBeFocused();

      // 2ページ目の未読も既読になっている
      await inbox.getByRole('link', { name: 'すべて見る', exact: true }).click();
      const history = page.getByRole('main');
      await moreButtonOf(history).click();
      await expect(rowOf(history, 22)).toBeVisible();
      await expect(history.getByRole('button', { name: UNREAD_NAME })).toHaveCount(0);
      await expect(readAllButtonOf(history)).toHaveCount(0);
    },
  );

  test(
    '履歴の一括既読は、読み込み済みでないページの未読も既読にし、失敗しても再試行できる',
    { tag: '@smoke' },
    async ({ page }) => {
      let failing = true;
      await page.route(
        isReadAllRequest,
        failWhile(() => failing),
      );
      await page.goto('/notifications');
      const history = page.getByRole('main');
      await expect(rowOf(history, 1)).toBeVisible();

      await readAllButtonOf(history).press('Enter');
      await expect(
        history.getByText('すべて既読にできませんでした', { exact: true }),
      ).toBeVisible();
      await expect(readAllButtonOf(history)).toBeVisible();
      // 失敗してもフォーカスは操作した位置に残り、Enter で再試行できる
      await expect(history.locator('button:focus')).toHaveCount(1);

      failing = false;
      await page.keyboard.press('Enter');
      await expect(readAllButtonOf(history)).toHaveCount(0);
      await expect(history.getByRole('button', { name: UNREAD_NAME })).toHaveCount(0);
      await expect(history.getByRole('link', { name: UNREAD_NAME })).toHaveCount(0);
      await expect(history.getByRole('heading', { name: 'お知らせ', exact: true })).toBeFocused();

      await moreButtonOf(history).click();
      await expect(rowOf(history, 22)).toBeVisible();
      await expect(history.getByRole('button', { name: UNREAD_NAME })).toHaveCount(0);
    },
  );

  test(
    '追加読み込み中に既読にしても、古い取得結果で表示が戻らない',
    { tag: '@smoke' },
    async ({ page }) => {
      const gate = createGate();
      await page.route(isNextPageRequest, async (route) => {
        await gate.opened;
        await route.fallback();
      });
      await page.goto('/notifications');
      const history = page.getByRole('main');
      const nextPageRequest = page.waitForRequest((request) =>
        isNextPageRequest(new URL(request.url())),
      );
      await moreButtonOf(history).click();
      await nextPageRequest;

      await unreadButtonOf(history, 2).press('Enter');
      await expect(unreadButtonOf(history, 2)).toHaveCount(0);
      const staleResponse = page.waitForResponse((response) =>
        isNextPageRequest(new URL(response.url())),
      );
      gate.open();
      await staleResponse;

      await expect(moreButtonOf(history)).toBeEnabled();
      await expect(rowHeadingsOf(history)).toHaveCount(20);
      await moreButtonOf(history).click();
      await expect(rowHeadingsOf(history)).toHaveText(titles(1, 25));
      await expect(unreadButtonOf(history, 2)).toHaveCount(0);
    },
  );

  test(
    '読み込み中と取得失敗を区別し、キーボードで再試行できる',
    { tag: '@smoke' },
    async ({ page }) => {
      let failing = true;
      const gate = createGate();
      const respond = failWhile(() => failing);
      await page.route(isListRequest, async (route) => {
        await gate.opened;
        await respond(route);
      });

      await page.goto('/');
      const inbox = inboxOf(page);
      const emptyMessage = inbox.getByText('お知らせはありません', { exact: true });
      await expect(inbox.getByText('お知らせを読み込み中', { exact: true })).toBeVisible();
      await expect(emptyMessage).toHaveCount(0);

      gate.open();
      await expect(
        inbox.getByText('お知らせを取得できませんでした', { exact: true }),
      ).toBeVisible();
      await expect(emptyMessage).toHaveCount(0);

      failing = false;
      await retryButtonOf(inbox).press('Enter');
      await expect(rowHeadingsOf(inbox)).toHaveText(titles(1, 5));
      await expect(inbox.getByRole('heading', { name: 'お知らせ', exact: true })).toBeFocused();
    },
  );

  test(
    '既読と続きの取得に失敗しても表示を保ち、キーボードで再試行できる',
    { tag: '@smoke' },
    async ({ page }) => {
      let readFailing = true;
      let nextPageFailing = true;
      await page.route(
        isReadRequest,
        failWhile(() => readFailing),
      );
      await page.route(
        isNextPageRequest,
        failWhile(() => nextPageFailing),
      );

      await page.goto('/');
      const inbox = inboxOf(page);
      const row = rowOf(inbox, 2);
      await unreadButtonOf(row, 2).press('Enter');
      await expect(row.getByText('既読にできませんでした', { exact: true })).toBeVisible();
      await expect(unreadButtonOf(row, 2)).toBeVisible();
      await expect(inbox.getByText('未読 7件', { exact: true })).toBeVisible();
      await expect(row.locator('button:focus')).toHaveCount(1);

      readFailing = false;
      await page.keyboard.press('Enter');
      await expect(inbox.getByText('未読 6件', { exact: true })).toBeVisible();
      await expect(row).toHaveCount(0);
      await expect(inbox.getByRole('heading', { name: 'お知らせ', exact: true })).toBeFocused();

      await inbox.getByRole('link', { name: 'すべて見る', exact: true }).click();
      const history = page.getByRole('main');
      await moreButtonOf(history).press('Enter');
      await expect(
        history.getByText('続きのお知らせを取得できませんでした', { exact: true }),
      ).toBeVisible();
      await expect(rowHeadingsOf(history)).toHaveText(titles(1, 20));
      await expect(retryButtonOf(history)).toBeFocused();

      nextPageFailing = false;
      await page.keyboard.press('Enter');
      await expect(rowHeadingsOf(history)).toHaveText(titles(1, 25));
      await expect(rowOf(history, 21)).toBeFocused();
    },
  );

  test(
    '未読がなく履歴があれば、そのことを示して履歴へ案内する',
    { tag: '@smoke' },
    async ({ page }) => {
      await resetNotifications({ allRead: true });
      await page.goto('/');
      const inbox = inboxOf(page);
      await expect(inbox.getByText('未読のお知らせはありません', { exact: true })).toBeVisible();
      await expect(inbox.getByText('お知らせはありません', { exact: true })).toHaveCount(0);
      await expect(inbox.getByRole('article')).toHaveCount(0);

      await inbox.getByRole('link', { name: 'すべて見る', exact: true }).click();
      const history = page.getByRole('main');
      await expect(rowHeadingsOf(history)).toHaveText(titles(1, 20));
      await expect(history.getByRole('button', { name: UNREAD_NAME })).toHaveCount(0);
      await expect(history.getByRole('link', { name: UNREAD_NAME })).toHaveCount(0);
      await expect(readAllButtonOf(history)).toHaveCount(0);
    },
  );
});

test.describe('シフト公開のお知らせ', () => {
  test.use({ storageState: authStatePath('manager') });
  test.beforeEach(async () => resetPublicationDraft());

  test(
    'シフトを公開すると担当者の受信箱に届き、公開日を開いて既読にできる',
    { tag: '@smoke' },
    async ({ page, browser }) => {
      // 2ロールの複数画面を通すため、単一操作のテストより長い実行枠を確保する。
      test.setTimeout(60_000);
      const member = await browser.newContext({ storageState: authStatePath('member') });
      try {
        await blockExternalRequests(member);
        const memberPage = await member.newPage();
        await memberPage.clock.setFixedTime(`${BUSINESS_DATE}T09:00:00+09:00`);
        await page.clock.setFixedTime(`${BUSINESS_DATE}T09:00:00+09:00`);

        await page.goto('/shifts/manage?department=ski');
        await page
          .getByRole('button', {
            name: new RegExp(`${Number(BUSINESS_DATE.slice(5, 7))}/20.*の割り当てを編集`),
          })
          .click();
        await page
          .getByRole('switch', { name: 'この枠をメンバーに公開' })
          .click(ON_PUBLICATION_LABEL);
        await expect(page.getByRole('switch', { name: 'この枠をメンバーに公開' })).toBeChecked();
        // 日の画面には保存がないため、一覧へ戻って保存する
        await page.getByRole('button', { name: '一覧' }).click();
        await page.getByRole('button', { name: '変更を保存' }).click();
        await expect(page.getByRole('button', { name: '変更を保存' })).toBeHidden();

        await memberPage.goto('/');
        const inbox = inboxOf(memberPage);
        const row = inbox.getByRole('article', { name: 'シフトが公開されました', exact: true });
        await expect(row).toContainText(`${BUSINESS_DATE} / スキー / 一般レッスン`);
        await expect(inbox.getByText('未読 1件', { exact: true })).toBeVisible();

        // 通知行を開いた時点で既読になる
        const readResponse = memberPage.waitForResponse(
          (response) => isReadRequest(new URL(response.url())) && response.status() === 200,
        );
        await row.getByRole('link', { name: 'シフトが公開されました 未読', exact: true }).click();
        await expect(memberPage).toHaveURL(new RegExp(`/shifts\\?.*date=${BUSINESS_DATE}`));
        await expect(
          memberPage.getByRole('button', { name: /一般レッスン.*鈴木 次郎/ }),
        ).toBeVisible();
        await readResponse;

        await memberPage.goto('/');
        await expect(inbox.getByText('未読のお知らせはありません', { exact: true })).toBeVisible();
        await inbox.getByRole('link', { name: 'すべて見る', exact: true }).click();
        const published = memberPage
          .getByRole('main')
          .getByRole('article', { name: 'シフトが公開されました', exact: true });
        await expect(published).toBeVisible();
        await expect(published.getByRole('link', { name: UNREAD_NAME })).toHaveCount(0);
      } finally {
        await member.close();
      }
    },
  );
});

test.describe('お知らせがない利用者', () => {
  // fixture は ADMIN 宛てを投入しないため、他のユーザーに通知があっても全件なしになる
  test.use({ storageState: authStatePath('admin') });
  test.beforeEach(async () => resetNotifications());

  test('お知らせが1件もないことを示す', { tag: '@smoke' }, async ({ page }) => {
    await page.goto('/');
    const inbox = inboxOf(page);
    await expect(inbox.getByText('お知らせはありません', { exact: true })).toBeVisible();
    await expect(inbox.getByRole('article')).toHaveCount(0);
    await expect(inbox.getByRole('link', { name: 'すべて見る', exact: true })).toHaveCount(0);

    await page.goto('/notifications');
    const history = page.getByRole('main');
    await expect(history.getByText('お知らせはありません', { exact: true })).toBeVisible();
    await expect(history.getByRole('article')).toHaveCount(0);
    await expect(moreButtonOf(history)).toHaveCount(0);
  });
});
