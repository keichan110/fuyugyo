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
        await expect(dialog.getByText('部門を選んでシフト表のPDFを作成します。')).toBeVisible();
        await dialog.getByRole('button', { name: 'リンクを発行' }).click();

        await expect(dialog.getByText('有効期限:')).toBeVisible();
        // 発行後は発行前の案内文を出さない
        await expect(dialog.getByText('PDFを作成します。')).toHaveCount(0);
        const url = await dialog
          .getByRole('link', { name: '開く', exact: true })
          .getAttribute('href');
        if (!url) throw new Error('公開リンクがありません');
        expect(new URL(url).searchParams.get('openExternalBrowser')).toBe('1');
        // 「開く」が上、「リンクをコピー」が下の縦並び
        const open = await dialog.getByRole('link', { name: '開く', exact: true }).boundingBox();
        const copy = await dialog.getByRole('button', { name: 'リンクをコピー' }).boundingBox();
        if (!open || !copy) throw new Error('操作ボタンの位置を取得できません');
        expect(open.y).toBeLessThan(copy.y);
        await expect(dialog.getByRole('link', { name: 'LINEで送る' })).toHaveCount(0);

        // Cookie を持たない別の利用者として開く
        const anonymous = await playwright.request.newContext({
          storageState: { cookies: [], origins: [] },
        });
        const response = await anonymous.get(url);
        expect(response.status()).toBe(200);
        expect(response.headers()['content-type']).toBe('application/pdf');
        expect((await response.body()).subarray(0, 4).toString()).toBe('%PDF');
        await anonymous.dispose();

        // キャンセルで発行前の部門選択に戻る
        await dialog.getByRole('button', { name: 'キャンセル' }).click();
        await expect(dialog.getByRole('button', { name: 'リンクを発行' })).toBeVisible();
        await expect(dialog.getByText('有効期限:')).toHaveCount(0);
        await expect(dialog.getByText('部門を選んでシフト表のPDFを作成します。')).toBeVisible();
      } finally {
        await cleanup();
      }
    },
  );
});
