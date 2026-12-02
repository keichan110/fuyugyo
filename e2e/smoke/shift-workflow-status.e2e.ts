import { authStatePath } from '../fixtures/auth-state.ts';
import { resetAvailabilityRequests, resetPublicationDraft } from '../fixtures/business-data.ts';
import { expect, test } from '../fixtures/test.ts';

test.describe('シフト管理の状況エリア', () => {
  test.use({ storageState: authStatePath('admin') });

  test(
    '閉じた状態で始まり、開くと配置・公開・自動割当の操作へ進める',
    { tag: '@smoke' },
    async ({ page }) => {
      await resetAvailabilityRequests();
      await resetPublicationDraft();
      await page.goto('/shifts/manage?department=ski');

      const trigger = page.getByRole('button', { name: '希望・配置・公開の状況' });
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await expect(trigger).toContainText('募集なし');
      await expect(trigger).toContainText(/配置(不足あり)?\d+\/\d+/);
      await expect(trigger).toContainText(/公開\d+\/\d+/);

      await trigger.click();
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      const assign = page.getByRole('group', { name: '配置する' });
      const publish = page.getByRole('group', { name: '公開する' });

      // 必要人数の一括設定は既存のモーダルを開く
      await assign.getByRole('button', { name: '必要人数を一括設定' }).click();
      const bulk = page.getByRole('dialog', { name: '必要人数を一括設定' });
      await expect(bulk).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(bulk).toBeHidden();

      // 月次公開は既存の公開範囲ダイアログを開く
      await publish.getByRole('button', { name: /まで公開$|^公開範囲を変更$/ }).click();
      const publication = page.getByRole('dialog', { name: 'シフトの公開範囲' });
      await expect(publication).toBeVisible();
      await publication.getByRole('button', { name: 'キャンセル' }).click();
      await expect(publication).toBeHidden();

      // 自動割当に入ると状況エリアは閉じて操作できなくなり、キャンセルで戻る
      await assign.getByRole('button', { name: '自動割当' }).click();
      await expect(page.getByText(/自動割当する日を選択/)).toBeVisible();
      await expect(trigger).toBeDisabled();
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await page.getByRole('button', { name: 'キャンセル' }).click();
      await expect(trigger).toBeEnabled();
    },
  );
});
