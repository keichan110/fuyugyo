import { authStatePath } from '../fixtures/auth-state.ts';
import { resetAvailabilityRequests } from '../fixtures/business-data.ts';
import { BUSINESS_DATE, BUSINESS_MONTH } from '../fixtures/business-date.ts';
import { expect, test } from '../fixtures/test.ts';
import { openWorkflowStatus } from '../fixtures/workflow-status.ts';

test.describe('勤務可否の回答状況', () => {
  test.use({ storageState: authStatePath('manager') });

  test('シフト管理から表示中の月の回答状況を一覧できる', { tag: '@smoke' }, async ({ page }) => {
    // 集計はサーバーの当日以降が対象のため、画面の表示月も実行日より先の月にする
    await resetAvailabilityRequests();
    await page.clock.setFixedTime(`${BUSINESS_DATE}T09:00:00+09:00`);
    await page.goto('/shifts/manage?department=ski');
    // 回答依頼がなければ、表示中の月が対象になる
    await openWorkflowStatus(page);
    await page.getByRole('button', { name: '回答状況を見る' }).click();

    const dialog = page.getByRole('dialog', { name: '勤務可否の回答状況' });
    const year = Number(BUSINESS_MONTH.slice(0, 4));
    const month = Number(BUSINESS_MONTH.slice(5, 7));
    await expect(dialog.getByText(`スキー・${year}年${month}月`)).toBeVisible();
    // 伊藤 二郎は seed でユーザーを紐付けていないインストラクター
    const row = dialog.getByRole('row', { name: /伊藤 二郎/ });
    await expect(row).toContainText(/\d+日/);
    await expect(row).toContainText('未連携');

    await dialog.getByRole('button', { name: '閉じる' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { name: 'スキーのシフト管理' })).toBeVisible();
  });
});
