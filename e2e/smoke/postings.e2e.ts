import { authStatePath } from '../fixtures/auth-state.ts';
import { seedPostingShift } from '../fixtures/postings.ts';
import { expect, test } from '../fixtures/test.ts';

test.describe('シフト表の印刷', () => {
  test.use({ storageState: authStatePath('member') });

  test(
    '発行したリンクは、ログインせずに PDF を開ける',
    { tag: '@smoke' },
    async ({ page, playwright }) => {
      const cleanup = await seedPostingShift();
      try {
        await page.goto('/shifts');
        await page.getByRole('button', { name: '印刷', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: '印刷' });
        await dialog.getByRole('combobox', { name: '部門' }).click();
        await page.getByRole('option', { name: 'スキー' }).click();
        await dialog.getByRole('button', { name: 'リンクを発行' }).click();

        await expect(dialog.getByText('有効期限:')).toBeVisible();
        const url = await dialog.getByRole('link', { name: '自分で開く' }).getAttribute('href');
        if (!url) throw new Error('公開リンクがありません');
        expect(new URL(url).searchParams.get('openExternalBrowser')).toBe('1');
        await expect(dialog.getByRole('link', { name: 'LINEで送る' })).toHaveAttribute(
          'href',
          `https://line.me/R/share?text=${encodeURIComponent(url)}`,
        );

        // Cookie を持たない別の利用者として開く
        const anonymous = await playwright.request.newContext({
          storageState: { cookies: [], origins: [] },
        });
        const response = await anonymous.get(url);
        expect(response.status()).toBe(200);
        expect(response.headers()['content-type']).toBe('application/pdf');
        expect((await response.body()).subarray(0, 4).toString()).toBe('%PDF');
        await anonymous.dispose();
      } finally {
        await cleanup();
      }
    },
  );
});
