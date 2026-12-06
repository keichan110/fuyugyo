import { expect, test } from '../fixtures/test.ts';

test(
  '未認証で保護画面にアクセスするとログイン画面へ遷移する',
  { tag: '@smoke' },
  async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/login/);
  },
);

test('未認証で保護 API にアクセスすると 401 を返す', { tag: '@smoke' }, async ({ request }) => {
  const response = await request.get('/api/auth/me');
  expect(response.status()).toBe(401);
});

// 管理者専用画面でも、未ログインなら元のパスと検索文字列を保持してログインへ遷移する
for (const [from, expected] of [
  [
    '/shift-types?tab=a&q=%E3%82%B9%E3%82%AD%E3%83%BC',
    '/shift-types?tab=a&q=%E3%82%B9%E3%82%AD%E3%83%BC',
  ],
  ['/weather-point?x=1&y=2', '/weather-point?x=1&y=2'],
  // 旧 URL は正規の /shift-types に置き換えられてから、その戻り先でログインへ遷移する
  ['/certification-requirements', '/shift-types'],
] as const) {
  test(
    `未認証で ${from} を開くと戻り先付きでログインへ遷移する`,
    { tag: '@smoke' },
    async ({ page }) => {
      await page.goto(from);
      await expect(page).toHaveURL(/\/login\?/);
      const url = new URL(page.url());
      expect(url.pathname).toBe('/login');
      expect(url.searchParams).toEqual(new URLSearchParams({ redirect: expected }));
    },
  );
}
