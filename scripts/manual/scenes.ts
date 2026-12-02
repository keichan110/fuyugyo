import { join } from 'node:path';

import { devices, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

type Options = {
  origin: string;
  cookie: Parameters<BrowserContext['addCookies']>[0][number];
  today: string;
  images: string;
};

type Scene = (page: Page, screenshot: (name: string) => Promise<unknown>) => Promise<void>;

/** 各ロールで章ごとの掲載画像を撮影する。 */
export async function captureChapter(chapter: string, browser: Browser, options: Options) {
  const context = await browser.newContext({
    ...(chapter.startsWith('manager/')
      ? { viewport: { width: 1440, height: 950 } }
      : devices['Pixel 7']),
    baseURL: options.origin,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    colorScheme: 'light',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  try {
    if (chapter !== 'member/getting-started') {
      await context.addCookies([options.cookie]);
    }
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === options.origin ? route.continue() : route.abort(),
    );
    const page = await context.newPage();
    await page.clock.setFixedTime(`${options.today}T09:00:00+09:00`);
    const screenshot = (name: string) =>
      page.screenshot({ path: join(options.images, `${name}.png`), animations: 'disabled' });
    const scenes: Record<string, Scene> = {
      'member/getting-started': async () => {
        await page.goto('/login');
        await expect(page.getByRole('button', { name: /LINEでログイン/ })).toBeVisible();
        await screenshot('login');
        await context.addCookies([options.cookie]);
        await page.goto('/');
        await page.getByRole('button', { name: 'その他', exact: true }).click();
        await expect(page.getByRole('button', { name: 'ログアウト' })).toBeVisible();
        await screenshot('account-menu');
      },
      'member/schedule': async () => {
        await page.goto('/');
        const team = page.getByRole('region', { name: '全体の予定' });
        const personal = page.getByRole('region', { name: '個人の予定' });
        await expect(team.getByText('鈴木 次郎', { exact: true })).toBeVisible();
        await team.screenshot({ path: join(options.images, 'team.png'), animations: 'disabled' });
        const upcoming = personal.getByText('一般レッスン', { exact: true }).first();
        await expect(upcoming).toBeVisible();
        await personal.getByRole('heading', { name: '個人の予定' }).scrollIntoViewIfNeeded();
        await screenshot('personal');
      },
      'member/shifts': async () => {
        await page.goto(`/shifts?date=${options.today}`);
        const shift = page.getByRole('button', { name: /一般レッスン.*鈴木 次郎/ }).first();
        await expect(shift).toBeVisible();
        await screenshot('agenda');
        await page.getByRole('button', { name: '印刷', exact: true }).click();
        await expect(page.getByRole('dialog', { name: 'シフト表を印刷' })).toBeVisible();
        await screenshot('print-settings');
      },
      'member/notifications': async () => {
        await page.goto('/');
        await expect(page.getByRole('heading', { name: 'シフトが公開されました' })).toBeVisible();
        await screenshot('inbox');
        await page.getByRole('link', { name: 'すべて見る' }).click();
        await page.getByRole('button', { name: '既読にする' }).click();
        await expect(page.getByRole('article').getByText(/· 既読/)).toBeVisible();
        await screenshot('history');
      },
      'manager/users': async () => {
        await page.goto('/users');
        await page
          .getByRole('row', { name: /鈴木 次郎/ })
          .getByRole('button', { name: '編集' })
          .click();
        await expect(page.getByPlaceholder('インストラクターを選択')).toBeVisible();
        await screenshot('user-edit');
      },
      'manager/roster': async () => {
        await page.goto('/certifications');
        await page.getByRole('button', { name: '登録', exact: true }).first().click();
        await expect(page.getByRole('dialog', { name: '資格を追加' })).toBeVisible();
        await screenshot('certification');
        await page.goto('/instructors');
        await page.getByRole('button', { name: '登録', exact: true }).first().click();
        await expect(page.getByRole('dialog', { name: 'インストラクターを追加' })).toBeVisible();
        await screenshot('instructor');
      },
      'manager/shift-management': async () => {
        await page.goto('/shifts/manage?department=ski');
        const day = new Date(`${options.today}T00:00:00Z`);
        const date = `${day.getUTCMonth() + 1}月${day.getUTCDate()}日`;
        const edit = page.getByRole('button', {
          name: new RegExp(`(?:^|\\D)${date}(?![0-9]).*の割り当てを編集`),
        });
        await edit.filter({ visible: true }).click();
        await expect(page.getByRole('checkbox', { name: '鈴木 次郎' })).toBeVisible();
        await screenshot('assignment');
        await expect(page.getByRole('switch', { name: 'この枠をメンバーに公開' })).toBeVisible();
        await page.getByRole('switch', { name: 'この枠をメンバーに公開' }).click();
        await expect(page.getByRole('dialog', { name: 'この枠を公開しますか？' })).toBeVisible();
        await screenshot('publication');
        await page
          .getByRole('dialog', { name: 'この枠を公開しますか？' })
          .getByRole('button', { name: 'キャンセル' })
          .click();

        await page.getByRole('button', { name: '希望・配置・公開の状況' }).click();
        const collect = page.getByRole('group', { name: '希望を集める' });
        await collect.getByRole('button', { name: '募集を作成' }).click();
        const request = page.getByRole('dialog', { name: 'シフト希望の回答依頼を作成' });
        // 実行日にかかわらず、締切日と募集期間を未来に置く。
        const startOffset = 14;
        const endOffset = 20;
        const requestDate = (offset: number) =>
          new Date(day.getTime() + offset * 86_400_000)
            .toISOString()
            .slice(0, 10)
            .replaceAll('-', '/');
        await request.getByRole('textbox', { name: '対象開始日' }).fill(requestDate(startOffset));
        await request.getByRole('textbox', { name: '対象終了日' }).fill(requestDate(endOffset));
        await request.getByRole('textbox', { name: '締切日' }).fill(requestDate(7));
        await request.getByRole('textbox', { name: '締切日' }).blur();
        await screenshot('request');
        await request.getByRole('button', { name: '保存' }).click();
        await expect(request).toBeHidden();
        await expect(collect).toContainText('を募集中');
        await screenshot('workflow');
        await collect.getByRole('button', { name: '回答状況を見る' }).click();
        const status = page.getByRole('dialog', { name: '勤務可否の回答状況' });
        const unansweredDays = endOffset - startOffset + 1;
        await expect(status.getByRole('row', { name: /鈴木 次郎/ })).toContainText(
          `${unansweredDays}日`,
        );
        await screenshot('answer-status');
      },
      'manager/season-analysis': async () => {
        await page.goto('/analysis/season');
        await expect(page.getByText('延べ勤務日数', { exact: true }).first()).toBeVisible();
        await screenshot('analysis');
      },
    };
    const scene = scenes[chapter];
    if (!scene) {
      throw new Error(`撮影シナリオがありません: ${chapter}`);
    }
    await scene(page, screenshot);
  } finally {
    await context.close();
  }
}
