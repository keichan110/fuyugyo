import type { Page } from '@playwright/test';

import { expect } from './test.ts';

/**
 * シフト管理の「希望・配置・公開の状況」を開き、開くアニメーションが終わるまで待つ。
 * 途中は中のボタンが動き続け、押してから離すまでにずれるとクリックが成立しないため。
 */
export async function openWorkflowStatus(page: Page): Promise<void> {
  const trigger = page.getByRole('button', { name: '希望・配置・公開の状況' });
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const panel = page.locator(`[id="${await trigger.getAttribute('aria-controls')}"]`);
  // 開閉中だけ高さが固定され、開き終わると外れる
  await expect.poll(() => panel.evaluate((element) => element.style.height)).toBe('');
}
