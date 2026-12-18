import { authStatePath } from '../fixtures/auth-state.ts';
import { resetSmokeAssignment } from '../fixtures/business-data.ts';
import { expect, test } from '../fixtures/test.ts';

test.describe('シフト管理（手動割当）', () => {
  test.use({ storageState: authStatePath('admin') });
  test.beforeEach(async () => resetSmokeAssignment());

  test(
    '空きのあるシフトにインストラクターを割り当てて保存でき、リロード後も残る',
    {
      tag: '@smoke',
    },
    async ({ page }) => {
      await page.goto('/shifts/manage');
      await page.getByRole('button', { name: 'スキーのシフト管理を開く' }).click();
      await expect(page.getByRole('heading', { name: 'スキーのシフト管理' })).toBeVisible();

      // 1/18（日）は seed の下書きシフト（必要人数2・未配置）
      const dateButton = page.getByRole('button', { name: /1\/18（日）の割り当てを編集/ });
      await dateButton.click();
      await page.getByRole('checkbox', { name: '伊藤 二郎' }).click();
      await page.getByRole('button', { name: '下書きを保存' }).click();
      await expect(page.getByText(/^未保存の変更 \d+件$/)).toBeHidden();

      // リロード後も割り当てが保存されている（フォームの URL は部門を保持する）
      await page.reload();
      await page.getByRole('button', { name: /1\/18（日）の割り当てを編集/ }).click();
      await expect(page.getByRole('checkbox', { name: '伊藤 二郎' })).toBeChecked();
    },
  );
  test(
    'スマホでは月の日付が一日一行で並び、ページと一緒にスクロールする',
    {
      tag: '@smoke',
    },
    async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 });
      await page.goto('/shifts/manage');
      await page.getByRole('button', { name: 'スキーのシフト管理を開く' }).click();
      await expect(page.getByRole('heading', { name: 'スキーのシフト管理' })).toBeVisible();

      const list = page.getByRole('group', { name: '月の配置日付リスト' });
      const rows = list.locator('[data-shift-list-date]');
      await expect(rows.first()).toBeVisible();

      // 各行は高さ44〜48pxの一行に収まる
      const heights = await rows.evaluateAll((elements) =>
        elements.map((element) => element.getBoundingClientRect().height),
      );
      for (const height of heights) {
        expect(height).toBeGreaterThanOrEqual(44);
        expect(height).toBeLessThanOrEqual(48);
      }

      // 一覧は内側でスクロールせず、初期表示で約10日が見える
      const overflowY = await list.evaluate((element) => getComputedStyle(element).overflowY);
      expect(overflowY).toBe('visible');
      const visibleCount = await rows.evaluateAll(
        (elements) =>
          elements.filter((element) => element.getBoundingClientRect().bottom <= window.innerHeight)
            .length,
      );
      expect(visibleCount).toBeGreaterThanOrEqual(6);

      // 部門・勤務種別・月切替は横一列に並ぶ
      const tops = await Promise.all(
        [
          page.getByRole('heading', { name: 'スキーのシフト管理' }),
          page.getByRole('combobox', { name: '勤務種別' }),
          page.getByRole('button', { name: '前月' }).first(),
        ].map(async (locator) => (await locator.boundingBox())?.y ?? Number.NaN),
      );
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(40);

      // 320px でも横スクロールしない
      await page.setViewportSize({ width: 320, height: 640 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    },
  );
});
