import { join } from 'node:path';

import { devices, expect, type Browser, type BrowserContext } from '@playwright/test';

type CaptureOptions = {
  origin: string;
  cookie: Parameters<BrowserContext['addCookies']>[0][number];
  month: string;
  images: string;
};

/** MEMBER のシフト希望を登録し、スマホの操作手順と PC の入口を撮影する。 */
export async function captureAvailability(
  browser: Browser,
  options: CaptureOptions,
): Promise<void> {
  const dateLabel = `${options.month.slice(0, 4)}年${Number(options.month.slice(5))}月20日`;
  for (const layout of ['desktop', 'mobile'] as const) {
    const context = await browser.newContext({
      ...(layout === 'mobile' ? devices['Pixel 7'] : { viewport: { width: 1440, height: 950 } }),
      baseURL: options.origin,
      locale: 'ja-JP',
      timezoneId: 'Asia/Tokyo',
      colorScheme: 'light',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    try {
      await context.addCookies([options.cookie]);
      // サンプル画面の表示に必要なローカル通信だけを許可する。
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === options.origin ? route.continue() : route.abort(),
      );
      const page = await context.newPage();
      await page.clock.setFixedTime(`${options.month}-01T09:00:00+09:00`);
      await page.goto('/');
      const mobileNavigation = page.getByRole('navigation', { name: 'メインナビゲーション' });
      const navigation = layout === 'mobile' ? mobileNavigation : page;
      await navigation.getByRole('link', { name: 'シフト希望', exact: true }).click();
      const day = page.getByRole('button', { name: dateLabel, exact: true });
      await expect(day).toBeEnabled();

      const screenshot = async (name: string) => {
        await page.screenshot({
          path: join(options.images, `${name}.png`),
          animations: 'disabled',
        });
      };

      if (layout === 'desktop') {
        await screenshot('desktop-navigation');
        continue;
      }

      await screenshot('mobile-navigation');
      await day.click();
      await page.getByRole('combobox', { name: '状態', exact: true }).click();
      await page.getByRole('option', { name: '勤務可' }).click();
      await page
        .getByRole('textbox', { name: 'メモ', exact: true })
        .fill('午前・午後とも勤務できます');
      await page.getByRole('textbox', { name: 'メモ', exact: true }).blur();
      await screenshot('mobile-edit');

      await page.getByRole('button', { name: '反映', exact: true }).click();
      const save = page.getByRole('button', { name: '変更を保存', exact: true });
      await expect(save).toBeVisible();
      await screenshot('mobile-pending');

      await save.click();
      await expect(save).toBeHidden();
      await page.reload();
      await expect(day).toHaveAttribute('data-availability', 'AVAILABLE');
      await screenshot('mobile-saved');

      await page.getByRole('button', { name: '一括設定', exact: true }).click();
      const bulk = page.getByRole('dialog', { name: '一括設定' });
      await bulk.getByRole('checkbox', { name: '土', exact: true }).check();
      await bulk.getByRole('combobox', { name: '状態' }).click();
      await page.getByRole('option', { name: '勤務不可' }).click();
      await expect(bulk.getByRole('button', { name: '適用' })).toBeEnabled();
      await screenshot('mobile-bulk');
      await bulk.getByRole('button', { name: 'キャンセル' }).click();
      await expect(bulk).toBeHidden();

      const fillUnanswered = page.getByRole('button', { name: '未入力の日を勤務可にする' });
      // 固定ナビゲーションがボタンに重ならないところまでスクロールする。
      await fillUnanswered.evaluate((button) => button.scrollIntoView({ block: 'center' }));
      await fillUnanswered.click({ trial: true });
      await screenshot('mobile-fill-unanswered');
      await fillUnanswered.click();
      await expect(save).toBeVisible();
      await save.click();
      await expect(save).toBeHidden();
      await page.reload();
      const nextDay = page.getByRole('button', {
        name: dateLabel.replace('20日', '21日'),
        exact: true,
      });
      await expect(nextDay).toHaveAttribute('data-availability', 'AVAILABLE');
    } finally {
      await context.close();
    }
  }
}
