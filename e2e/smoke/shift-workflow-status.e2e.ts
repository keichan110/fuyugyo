import type { Page } from '@playwright/test';

import { authStatePath } from '../fixtures/auth-state.ts';
import {
  resetAvailabilityRequests,
  resetPublicationDraft,
  resetSmokeAssignment,
  seedSkiAvailabilityRequest,
} from '../fixtures/business-data.ts';
import { BUSINESS_DATE, businessDateOffset } from '../fixtures/business-date.ts';
import { expect, test } from '../fixtures/test.ts';
import { openWorkflowStatus } from '../fixtures/workflow-status.ts';

/** 閉じた状態の3項目が同じ行に収まり、シェブロンに重ならないことを確かめる。 */
async function expectSummaryFitsOneRow(page: Page) {
  const trigger = page.getByRole('button', { name: '希望・配置・公開の状況' });
  const chevron = await trigger.locator('.mantine-Accordion-chevron').boundingBox();
  if (!chevron) throw new Error('シェブロンが見つかりません');
  const measure = async (label: string) => {
    const box = await trigger.getByText(new RegExp(`^${label}`)).boundingBox();
    if (!box) throw new Error(`${label}の項目が見つかりません`);
    return box;
  };
  const collect = await measure('希望');
  const assign = await measure('配置');
  const publish = await measure('公開');
  for (const box of [collect, assign, publish]) {
    expect(Math.abs(box.y - collect.y)).toBeLessThan(2);
    expect(box.x + box.width).toBeLessThanOrEqual(chevron.x);
  }
  expect(collect.x + collect.width).toBeLessThanOrEqual(assign.x);
  expect(assign.x + assign.width).toBeLessThanOrEqual(publish.x);
}

test.describe('シフト管理の状況エリア', () => {
  test.use({ storageState: authStatePath('admin') });

  test(
    '閉じた状態で始まり、開くと配置・公開・自動配置の操作へ進める',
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

      await openWorkflowStatus(page);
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

      // 自動配置に入ると状況エリアは閉じて操作できなくなり、キャンセルで開き直す
      await assign.getByRole('button', { name: '自動配置' }).click();
      await expect(page.getByText(/配置案の対象/)).toBeVisible();
      await expect(trigger).toBeDisabled();
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await page.getByRole('button', { name: 'キャンセル' }).click();
      await expect(trigger).toBeEnabled();
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    },
  );

  test(
    '自動配置の操作欄が340px幅で集計付きの結果に切り替わる',
    { tag: '@smoke' },
    async ({ page }) => {
      await page.setViewportSize({ width: 340, height: 800 });
      await resetPublicationDraft();
      // 手動配置のスモークテストで保存される担当者を取り除き、1月18日を未配置にする。
      await resetSmokeAssignment();
      await page.goto('/shifts/manage?department=ski');

      const trigger = page.getByRole('button', { name: '希望・配置・公開の状況' });
      await openWorkflowStatus(page);
      await page.getByRole('button', { name: '自動配置' }).click();
      await expect(page.getByText('配置案の対象 1日', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '配置案をつくる' }).click();

      const result = page.getByRole('status').filter({ hasText: '日分の配置案を作成しました' });
      await expect(result).toBeVisible();
      await expect(result).toContainText('必要人数を満たした日');
      await expect(result).toContainText('最長連勤');
      await expect(result).toContainText('要調整の配置');
      await expect(page.getByRole('button', { name: '配置案をつくる' })).toBeHidden();
      await expect(trigger).toBeEnabled();
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');

      const box = await result.boundingBox();
      if (!box) throw new Error('自動配置の結果が見つかりません');
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(340);
    },
  );

  test(
    '幅340pxでも、募集なしと締切済みの概要が1行に収まりシェブロンと重ならない',
    { tag: '@smoke' },
    async ({ page }) => {
      await page.setViewportSize({ width: 340, height: 800 });

      await resetAvailabilityRequests();
      await page.goto('/shifts/manage?department=ski');
      await expect(page.getByRole('button', { name: '希望・配置・公開の状況' })).toContainText(
        '募集なし',
      );
      await expectSummaryFitsOneRow(page);

      // 締切の翌日に日本時間を固定して、締切済みにする
      await seedSkiAvailabilityRequest({
        startDate: BUSINESS_DATE,
        endDate: BUSINESS_DATE,
        deadlineDate: businessDateOffset(-1),
      });
      await page.clock.setFixedTime(`${BUSINESS_DATE}T09:00:00+09:00`);
      await page.goto('/shifts/manage?department=ski');
      await expect(page.getByRole('button', { name: '希望・配置・公開の状況' })).toContainText(
        '締切済み',
      );
      await expectSummaryFitsOneRow(page);
    },
  );

  test(
    '依頼期間が62日を超えても、概要と回答状況が全期間で表示される',
    { tag: '@smoke' },
    async ({ page }) => {
      await seedSkiAvailabilityRequest({
        startDate: BUSINESS_DATE,
        endDate: businessDateOffset(99),
        deadlineDate: businessDateOffset(-1),
      });
      await page.clock.setFixedTime(`${businessDateOffset(-10)}T09:00:00+09:00`);
      const statusRequests: string[] = [];
      page.on('request', (request) => {
        if (request.url().includes('/api/availabilities/status'))
          statusRequests.push(request.url());
      });
      await page.goto('/shifts/manage?department=ski');

      const trigger = page.getByRole('button', { name: '希望・配置・公開の状況' });
      await expect(trigger).toContainText(/希望\d+\/\d+/);
      await openWorkflowStatus(page);
      await page.getByRole('button', { name: '回答状況を見る' }).click();
      const dialog = page.getByRole('dialog', { name: '勤務可否の回答状況' });
      await expect(dialog.getByRole('table')).toBeVisible();
      await expect(dialog.getByRole('alert')).toHaveCount(0);
      // 100日は62日以内の2区間に分かれる
      expect(new Set(statusRequests).size).toBe(2);
    },
  );
});
