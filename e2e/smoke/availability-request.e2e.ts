import type { Locator } from '@playwright/test';

import { authStatePath } from '../fixtures/auth-state.ts';
import {
  resetAvailabilityRequests,
  resetPublicationDraft,
  seedSkiAvailabilityRequest,
} from '../fixtures/business-data.ts';
import { BUSINESS_DATE, businessDateOffset } from '../fixtures/business-date.ts';
import { expect, test } from '../fixtures/test.ts';
import { openWorkflowStatus } from '../fixtures/workflow-status.ts';

/** 画面表示用の YYYY/MM/DD。 */
const display = (date: string) => date.replaceAll('-', '/');

/**
 * 日付ボタンからカレンダーを開き、月移動ボタンで表示月をそろえて日付を選ぶ。
 * 選択するとカレンダーだけが閉じ、モーダルは開いたままになる。
 */
const pickDate = async (dialog: Locator, label: string, date: string) => {
  const field = dialog.getByRole('button', { name: new RegExp(`^${label}`) });
  await field.click();
  // カレンダーは親モーダルの外に描画されるため、日付ボタンの aria-controls から特定する
  const calendar = dialog.page().locator(`[id="${await field.getAttribute('aria-controls')}"]`);
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const heading = calendar.getByRole('button', { name: /^\d{4}年\d{1,2}月$/ });
  for (let i = 0; i < 24; i += 1) {
    const shown = /(\d{4})年(\d{1,2})月/.exec(await heading.innerText());
    const diff = (year - Number(shown?.[1])) * 12 + (month - Number(shown?.[2]));
    if (diff === 0) break;
    await calendar.getByRole('button', { name: diff > 0 ? '次の月' : '前の月' }).click();
  }
  // 前後の月の日付が同じ名前で並ぶため、表示月の日付に絞る
  await calendar
    .locator(
      `button[aria-label="${year}年${month}月${Number(date.slice(8))}日"]:not([data-outside])`,
    )
    .click();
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
    await openWorkflowStatus(page);
    const summary = page.getByRole('group', { name: '希望を集める' });
    await expect(summary).toContainText('募集していません');

    await summary.getByRole('button', { name: '募集を作成' }).click();
    const dialog = page.getByRole('dialog', { name: 'シフト希望の回答依頼を作成' });
    await pickDate(dialog, '対象開始日', startDate);
    await pickDate(dialog, '対象終了日', endDate);
    // 締切日を開始日以降にすると、保存前に弾かれる
    await pickDate(dialog, '締切日', startDate);
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog.getByRole('alert')).toContainText('締切日は対象開始日より前');

    await pickDate(dialog, '締切日', deadlineDate);
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog).toBeHidden();
    await expect(summary).toContainText(
      `${monthDay(startDate)}〜${monthDay(endDate)} を募集中・締切 ${monthDay(deadlineDate)}`,
    );

    // 設定済みでは編集の入口になり、現在の値が入っている
    await summary.getByRole('button', { name: '募集を編集' }).click();
    const editDialog = page.getByRole('dialog', { name: 'シフト希望の回答依頼を編集' });
    await expect(editDialog.getByRole('button', { name: /^締切日/ })).toContainText(
      display(deadlineDate),
    );
    await pickDate(editDialog, '対象終了日', businessDateOffset(5));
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
      await openWorkflowStatus(page);
      await page.getByRole('group', { name: '公開する' }).getByRole('button').click();
      const dialog = page.getByRole('dialog', { name: 'シフトの公開範囲' });
      await dialog.getByRole('button', { name: new RegExp(`^${display(BUSINESS_DATE)} `) }).click();
      await expect(dialog).toContainText('回答依頼の締切前です');
      await expect(dialog).toContainText(
        `スキーのシフト希望は対象期間 ${display(BUSINESS_DATE)}〜${display(BUSINESS_DATE)} を締切 ${display(businessDateOffset(-1))} まで受け付けています`,
      );

      await dialog.getByRole('button', { name: '公開範囲を更新' }).click();
      await expect(dialog).toBeHidden();
      await page
        .getByRole('button', {
          name: new RegExp(`${Number(BUSINESS_DATE.slice(5, 7))}/20.*の割り当てを編集`),
        })
        .click();
      await expect(page.getByRole('switch', { name: 'この枠をメンバーに公開' })).toBeChecked();
    },
  );
});
