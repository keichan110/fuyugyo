import type { Locator } from '@playwright/test';

import { authStatePath } from '../fixtures/auth-state.ts';
import {
  resetAvailabilityRequests,
  resetPublicationDraft,
  seedSkiAvailabilityRequest,
} from '../fixtures/business-data.ts';
import { BUSINESS_DATE, businessDateOffset } from '../fixtures/business-date.ts';
import { expect, test } from '../fixtures/test.ts';

/** 画面表示用の YYYY/MM/DD。 */
const display = (date: string) => date.replaceAll('-', '/');

/**
 * DateInput に日付を入力し、フォーカスを外してカレンダーを閉じる。
 * モバイル幅ではカレンダーが下の「保存」ボタンを覆い、クリックが届かなくなるため。
 * Escape はモーダルごと閉じてしまうので使わない。
 */
const fillDate = async (input: Locator, date: string) => {
  await input.fill(display(date));
  await input.blur();
};

/** 状況エリアに表示される M/D。 */
const monthDay = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

test.describe('シフト希望の回答依頼', () => {
  test.use({ storageState: authStatePath('manager') });

  test('部門の回答依頼を作成・編集・取り下げできる', { tag: '@smoke' }, async ({ page }) => {
    await resetAvailabilityRequests();
    const startDate = BUSINESS_DATE;
    const endDate = businessDateOffset(2);
    const deadlineDate = businessDateOffset(-1);

    await page.goto('/shifts/manage?department=ski');
    // 状況エリアは閉じた状態で始まり、依頼がなければ「募集なし」と出る
    const trigger = page.getByRole('button', { name: '希望・配置・公開の状況' });
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toContainText('募集なし');
    await trigger.click();
    const summary = page.getByRole('group', { name: '希望を集める' });
    await expect(summary).toContainText('募集していません');

    await summary.getByRole('button', { name: '募集を作成' }).click();
    const dialog = page.getByRole('dialog', { name: 'シフト希望の回答依頼を作成' });
    await fillDate(dialog.getByRole('textbox', { name: '対象開始日' }), startDate);
    await fillDate(dialog.getByRole('textbox', { name: '対象終了日' }), endDate);
    // 締切日を開始日以降にすると、保存前に弾かれる
    await fillDate(dialog.getByRole('textbox', { name: '締切日' }), startDate);
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog.getByRole('alert')).toContainText('締切日は対象開始日より前');

    await fillDate(dialog.getByRole('textbox', { name: '締切日' }), deadlineDate);
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog).toBeHidden();
    await expect(summary).toContainText(
      `${monthDay(startDate)}〜${monthDay(endDate)} を募集中・締切 ${monthDay(deadlineDate)}`,
    );

    // 設定済みでは編集の入口になり、現在の値が入っている
    await summary.getByRole('button', { name: '募集を編集' }).click();
    const editDialog = page.getByRole('dialog', { name: 'シフト希望の回答依頼を編集' });
    await expect(editDialog.getByRole('textbox', { name: '締切日' })).toHaveValue(
      display(deadlineDate),
    );
    await fillDate(editDialog.getByRole('textbox', { name: '対象終了日' }), businessDateOffset(5));
    await editDialog.getByRole('button', { name: '保存' }).click();
    await expect(summary).toContainText(`〜${monthDay(businessDateOffset(5))}`);

    // 取り下げは確認後に反映する
    await summary.getByRole('button', { name: '募集を編集' }).click();
    await page
      .getByRole('dialog', { name: 'シフト希望の回答依頼を編集' })
      .getByRole('button', { name: '依頼を取り下げる' })
      .click();
    const confirm = page.getByRole('dialog', { name: '回答依頼を取り下げますか？' });
    await confirm.getByRole('button', { name: 'キャンセル' }).click();
    await expect(summary).toContainText(`締切 ${monthDay(deadlineDate)}`);
    await page
      .getByRole('dialog', { name: 'シフト希望の回答依頼を編集' })
      .getByRole('button', { name: '依頼を取り下げる' })
      .click();
    await confirm.getByRole('button', { name: '取り下げる' }).click();
    await expect(summary).toContainText('募集していません');
    await expect(trigger).toContainText('募集なし');
    await expect(summary.getByRole('button', { name: '募集を作成' })).toBeVisible();
  });

  test(
    '締切前に対象期間の枠を公開しようとすると警告するが、公開はできる',
    { tag: '@smoke' },
    async ({ page }) => {
      await resetPublicationDraft();
      await seedSkiAvailabilityRequest({
        startDate: BUSINESS_DATE,
        endDate: BUSINESS_DATE,
        deadlineDate: businessDateOffset(-1),
      });
      // 締切（対象日の前日）より前の日本時間に固定する。同じ月の10日で、画面の表示月は変わらない
      await page.clock.setFixedTime(`${businessDateOffset(-10)}T09:00:00+09:00`);

      await page.goto('/shifts/manage?department=ski');
      await page
        .getByRole('button', {
          name: new RegExp(`${Number(BUSINESS_DATE.slice(5, 7))}/20.*の割り当てを編集`),
        })
        .click();
      await page.getByRole('switch', { name: 'この枠をメンバーに公開' }).click();
      const dialog = page.getByRole('dialog', { name: 'この枠を公開しますか？' });
      await expect(dialog).toContainText('回答依頼の締切前です');
      await expect(dialog).toContainText(
        `スキーのシフト希望は対象期間 ${display(BUSINESS_DATE)}〜${display(BUSINESS_DATE)} を締切 ${display(businessDateOffset(-1))} まで受け付けています`,
      );

      await dialog.getByRole('button', { name: '公開する', exact: true }).click();
      await expect(page.getByRole('switch', { name: 'この枠をメンバーに公開' })).toBeChecked();
    },
  );
});
