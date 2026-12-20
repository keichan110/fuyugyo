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
      // 日の画面は件数と差分の確認だけで、未保存の日は公開できない
      const unsavedBar = page.getByRole('region', { name: '未保存の変更' });
      await expect(unsavedBar).toContainText('未保存 1件');
      await expect(unsavedBar.getByRole('button', { name: '差分を見る' })).toBeVisible();
      await expect(page.getByRole('button', { name: '下書きを保存' })).toHaveCount(0);
      await expect(page.getByRole('switch', { name: 'この枠をメンバーに公開' })).toBeDisabled();
      await expect(page.getByText('一覧で保存すると公開できます')).toBeVisible();

      // 一覧へ戻っても未保存が残り、取消は確認してから破棄する
      await page.getByRole('button', { name: '一覧' }).click();
      await page.setViewportSize({ width: 320, height: 640 });
      await expect(unsavedBar).toContainText('未保存 1件');
      // 「未保存 1件」は日の画面にも出るため、一覧のバー（ボタン3つ）に切り替わるまで待つ
      await expect(unsavedBar.getByRole('button')).toHaveCount(3);
      // 下部ナビの表示切替でバーが動くため、3つのボタンの位置は同じ瞬間に測る
      const barTops = await unsavedBar
        .getByRole('button')
        .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top));
      expect(barTops).toHaveLength(3);
      expect(new Set(barTops).size).toBe(1);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(0);
      await unsavedBar.getByRole('button', { name: '取消' }).click();
      const confirm = page.getByRole('dialog', { name: '未保存 1件をすべて取り消しますか？' });
      await confirm.getByRole('button', { name: 'キャンセル' }).click();
      await expect(confirm).toBeHidden();
      await unsavedBar.getByRole('button', { name: '下書きを保存' }).click();
      await expect(unsavedBar).toBeHidden();

      // リロード後に同じ日を開くと、割り当てが保存されている
      await page.reload();
      await dateButton.click();
      await expect(page.getByRole('checkbox', { name: '伊藤 二郎' })).toBeChecked();

      // 一覧へ戻って、同じ日をもう一度開ける
      await page.getByRole('button', { name: '一覧' }).click();
      await page.getByRole('button', { name: /1\/18（日）の割り当てを編集/ }).click();
      await expect(page.getByRole('checkbox', { name: '伊藤 二郎' })).toBeChecked();

      // 週送りは表示月の中にとどまり、月外の曜日は空白になる
      await page.goto('/shifts/manage?department=ski&date=2026-01-25');
      await page.getByRole('button', { name: '次の週' }).click();
      await expect(page).toHaveURL(/date=2026-01-31/);
      await expect(page.getByRole('button', { name: '次の週' })).toBeDisabled();
      // 1/26（月）〜1/31（土）の6日だけが日付ボタンになる
      await expect(
        page.getByRole('group', { name: '週の日付' }).locator('button[aria-pressed]'),
      ).toHaveCount(6);
    },
  );
  test(
    '未保存のまま別の月の日へ履歴移動すると確認し、キャンセルは保持・確定は破棄して移動する',
    {
      tag: '@smoke',
    },
    async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 });
      // 2月の日 → 1月の日の順に、アプリ内の移動として履歴を積む
      await page.goto('/shifts/manage?department=ski&date=2026-02-01');
      await page.evaluate(() => {
        window.history.pushState(
          { __TSR_index: 1, __TSR_key: 'e2e', key: 'e2e' },
          '',
          '/shifts/manage?department=ski&date=2026-01-18',
        );
      });
      await expect(page.getByRole('button', { name: /1\/18（日）/ })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      const assignee = page.getByRole('checkbox', { name: '伊藤 二郎' });
      await assignee.click();

      const unsavedBar = page.getByRole('region', { name: '未保存の変更' });
      const confirm = page.getByRole('dialog', { name: '未保存の変更があります' });
      await page.goBack();
      await expect(confirm).toContainText('対象月を変更する');
      await confirm.getByRole('button', { name: 'キャンセル' }).click();
      await expect(confirm).toBeHidden();
      await expect(page).toHaveURL(/date=2026-01-18/);
      await expect(
        page.getByRole('group', { name: '週の日付' }).getByRole('button', { pressed: true }),
      ).toHaveAccessibleName(/1\/18（日）/);
      await expect(unsavedBar).toContainText('未保存 1件');
      await expect(assignee).toBeChecked();

      await page.goBack();
      await confirm.getByRole('button', { name: '破棄して移動' }).click();
      await expect(page).toHaveURL(/date=2026-02-01/);
      await expect(
        page.getByRole('group', { name: '週の日付' }).getByRole('button', { pressed: true }),
      ).toHaveAccessibleName(/2\/1（日）/);
      await expect(unsavedBar).toBeHidden();
      await expect(confirm).toBeHidden();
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

      // 一覧は内側でスクロールせず、下部ナビに隠れずに8日以上が初期表示で見える（375×667の実測は8日）
      const overflowY = await list.evaluate((element) => getComputedStyle(element).overflowY);
      expect(overflowY).toBe('visible');
      const visibleCount = await rows.evaluateAll((elements) => {
        const navigationTop = document.querySelector('footer')?.getBoundingClientRect().top;
        const bottom = navigationTop ?? window.innerHeight;
        return elements.filter((element) => element.getBoundingClientRect().bottom <= bottom)
          .length;
      });
      expect(visibleCount).toBeGreaterThanOrEqual(8);

      // 見出しは部門名＋「のシフト管理」を全文表示し、その下で勤務種別・月切替が横一列に並ぶ
      const heading = page.getByRole('heading', { name: 'スキーのシフト管理' });
      await expect(heading).toHaveText('スキーのシフト管理');
      const headingBox = await heading.boundingBox();
      const tops = await Promise.all(
        [
          page.getByRole('combobox', { name: '勤務種別' }),
          page.getByRole('button', { name: '前月' }).first(),
        ].map(async (locator) => (await locator.boundingBox())?.y ?? Number.NaN),
      );
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(40);
      expect(headingBox?.y ?? Number.NaN).toBeLessThan(Math.min(...tops));

      // 320px でも横スクロールしない
      await page.setViewportSize({ width: 320, height: 640 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    },
  );

  test(
    '48em（768px）の境界でモバイルの日付リストとPCのカレンダーが排他に切り替わる',
    {
      tag: '@smoke',
    },
    async ({ page }) => {
      await page.setViewportSize({ width: 767, height: 900 });
      await page.goto('/shifts/manage');
      await page.getByRole('button', { name: 'スキーのシフト管理を開く' }).click();
      await expect(page.getByRole('heading', { name: 'スキーのシフト管理' })).toBeVisible();

      const list = page.getByRole('group', { name: '月の配置日付リスト' });
      const calendar = page.locator('[class*="calendarScrollArea"]');

      // 48em 未満（767px）は日付リストのみ。見出しは部門名＋「のシフト管理」を全文表示する
      await expect(list).toBeVisible();
      await expect(calendar).toBeHidden();
      await expect(page.getByRole('heading', { name: 'スキーのシフト管理' })).toHaveText(
        'スキーのシフト管理',
      );

      // 48em ちょうど（768px）はPCのカレンダーのみ。日付リストとの隙間・重なりを作らない
      await page.setViewportSize({ width: 768, height: 900 });
      await expect(calendar).toBeVisible();
      await expect(list).toBeHidden();
    },
  );
});
