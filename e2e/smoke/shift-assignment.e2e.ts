import type { Locator } from '@playwright/test';

import { shiftViewResponseSchema } from '../../src/features/shifts/schema.ts';
import { authStatePath } from '../fixtures/auth-state.ts';
import { resetPublicationDraft, resetSmokeAssignment } from '../fixtures/business-data.ts';
import { BUSINESS_DATE, businessDateOffset } from '../fixtures/business-date.ts';
import { expect, test } from '../fixtures/test.ts';
import { openWorkflowStatus } from '../fixtures/workflow-status.ts';

/**
 * 公開トグルは「公開」の文字の位置を押す。
 * WebKit では透明な input が全体に広がり、中央がスイッチとの境目に当たるとクリックできないため。
 */
const ON_PUBLICATION_LABEL = { position: { x: 8, y: 10 } };

/** 公開トグルの表示が固定ラベル「公開」だけで、補足の説明を持たないことを確かめる。 */
async function expectFixedLabel(publicationSwitch: Locator) {
  await expect(publicationSwitch).toHaveAccessibleDescription('');
  await expect
    .poll(() =>
      publicationSwitch.evaluate((input) =>
        input instanceof HTMLInputElement
          ? Array.from(input.labels ?? [], (label) => label.textContent).join('')
          : null,
      ),
    )
    .toBe('公開');
}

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
      // 日の画面は件数と差分の確認だけで、保存は一覧で行う
      const unsavedBar = page.getByRole('region', { name: '未保存の変更' });
      await expect(unsavedBar).toContainText('未保存 1件');
      await expect(unsavedBar.getByRole('button', { name: '差分を見る' })).toBeVisible();
      await expect(page.getByRole('button', { name: '下書きを保存' })).toHaveCount(0);
      // 未保存の編集があってもトグルは切り替えられ、同じ枠は1件のまま。戻すと公開の変更は残らない
      const publicationSwitch = page.getByRole('switch', { name: 'この枠をメンバーに公開' });
      await publicationSwitch.click(ON_PUBLICATION_LABEL);
      await expect(publicationSwitch).toBeChecked();
      await expect(page.getByRole('checkbox', { name: '伊藤 二郎' })).toBeDisabled();
      await expect(unsavedBar).toContainText('未保存 1件');
      await publicationSwitch.click(ON_PUBLICATION_LABEL);
      await expect(publicationSwitch).not.toBeChecked();
      await expect(page.getByRole('checkbox', { name: '伊藤 二郎' })).toBeEnabled();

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

  test(
    'PCで公開トグルは保存まで通信せず、競合しても手元に残り、公開したまま内容を直せる',
    {
      tag: '@smoke',
    },
    async ({ page }) => {
      test.setTimeout(60_000);
      await resetPublicationDraft();
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.clock.setFixedTime(`${BUSINESS_DATE}T09:00:00+09:00`);
      const writes: string[] = [];
      page.on('request', (request) => {
        if (request.method() === 'PUT') writes.push(new URL(request.url()).pathname);
      });

      await page.goto('/shifts/manage?department=ski');
      await page
        .getByRole('button', {
          name: new RegExp(`${Number(BUSINESS_DATE.slice(5, 7))}月20日.*の割り当てを編集`),
        })
        .click();
      const form = page.getByRole('region', { name: '枠の編集' });
      const publicationSwitch = form.getByRole('switch', { name: 'この枠をメンバーに公開' });
      const assignee = form.getByRole('checkbox', { name: '鈴木 次郎' });
      await expect(assignee).toBeChecked();
      const unsavedBar = page.getByRole('region').filter({ hasText: '未保存の変更' });

      // 切り替えただけでは通信せず、戻すと未保存から外れる
      await publicationSwitch.click(ON_PUBLICATION_LABEL);
      await expect(unsavedBar).toContainText('未保存の変更 1件');
      await expect(assignee).toBeDisabled();
      await expect(form.getByText('公開トグルをオフにすると編集できます')).toBeVisible();
      await expect(unsavedBar).not.toContainText('メンバーには公開されません');
      await unsavedBar.getByRole('button', { name: '差分' }).click();
      const diff = page.getByRole('dialog', { name: '差分' });
      await expect(diff).toContainText('非公開 → 公開');
      await diff.getByRole('button', { name: '閉じる' }).last().click();
      await publicationSwitch.click(ON_PUBLICATION_LABEL);
      await expect(unsavedBar).toBeHidden();
      expect(writes).toEqual([]);

      // 競合すると保存全体が失敗し、件数と配置とトグルは手元に残る
      await assignee.click();
      await publicationSwitch.click(ON_PUBLICATION_LABEL);
      const calendar = await page.request.get('/api/shifts/assignment-calendar', {
        params: { month: BUSINESS_DATE.slice(0, 7) },
      });
      const current = shiftViewResponseSchema
        .parse(await calendar.json())
        .shifts.find((item) => item.date === BUSINESS_DATE && item.department.code === 'ski');
      if (!current) throw new Error('対象日の下書きがありません');
      const interrupted = await page.request.put('/api/shifts/assignments', {
        data: {
          month: BUSINESS_DATE.slice(0, 7),
          departmentCode: 'ski',
          cells: [
            {
              date: BUSINESS_DATE,
              shiftTypeId: current.shiftType.id,
              instructorIds: current.assignedInstructors.map(({ id }) => id),
              description: '別の操作',
            },
          ],
        },
      });
      expect(interrupted.ok()).toBe(true);
      await unsavedBar.getByRole('button', { name: '変更を保存' }).click();
      await expect(page.getByText('シフトが更新されています')).toBeVisible();
      await expect(unsavedBar).toContainText('未保存の変更 1件');
      await expect(assignee).not.toBeChecked();
      await expect(publicationSwitch).toBeChecked();

      // 取り消して読み直すと公開できる
      await unsavedBar.getByRole('button', { name: 'キャンセル' }).click();
      await page.reload();
      await page
        .getByRole('button', {
          name: new RegExp(`${Number(BUSINESS_DATE.slice(5, 7))}月20日.*の割り当てを編集`),
        })
        .click();
      await publicationSwitch.click(ON_PUBLICATION_LABEL);
      await unsavedBar.getByRole('button', { name: '変更を保存' }).click();
      await expect(unsavedBar).toBeHidden();
      await expect(publicationSwitch).toBeChecked();

      // OFF → 編集 → ON は公開中の内容の変更になり、公開されたまま保存できる
      await publicationSwitch.click(ON_PUBLICATION_LABEL);
      await assignee.click();
      await publicationSwitch.click(ON_PUBLICATION_LABEL);
      await unsavedBar.getByRole('button', { name: '差分' }).click();
      await expect(diff).toContainText('公開中の内容の変更');
      await diff.getByRole('button', { name: '閉じる' }).last().click();
      // 画面移動は未保存として確認する
      await page.getByRole('button', { name: '翌月' }).first().click();
      const leave = page.getByRole('dialog', { name: '未保存の変更があります' });
      await leave.getByRole('button', { name: 'キャンセル' }).click();
      await unsavedBar.getByRole('button', { name: '変更を保存' }).click();
      await expect(unsavedBar).toBeHidden();
      await expect(publicationSwitch).toBeChecked();
      await expect(assignee).not.toBeChecked();
    },
  );

  test(
    'スマホで一覧から開いた日の候補者分析から、「一覧」1回で一覧へ戻り、再読み込みでは同じ日に残る',
    { tag: '@smoke' },
    async ({ page }) => {
      await resetPublicationDraft();
      await page.setViewportSize({ width: 375, height: 667 });
      await page.clock.setFixedTime(`${BUSINESS_DATE}T09:00:00+09:00`);
      const dayUrl = `/shifts/manage?department=ski&date=${BUSINESS_DATE}`;
      const analyze = page.getByRole('button', { name: '鈴木 次郎の分析を表示' }).first();
      const openDay = page.getByRole('button', {
        name: new RegExp(
          `${Number(BUSINESS_DATE.slice(5, 7))}/${Number(BUSINESS_DATE.slice(8))}（.*の割り当てを編集`,
        ),
      });
      await page.goto('/shifts/manage?department=ski');
      await openDay.click();
      await analyze.click();
      await expect(page).toHaveURL(`${dayUrl}&analysis=person`);
      await page.getByRole('button', { name: '一覧' }).click();
      await expect(page).toHaveURL('/shifts/manage?department=ski');
      await expect(openDay).toBeVisible();

      // 分析を開く遷移はログイン確認の応答を待つ。応答前に押しても1回で一覧へ戻る
      await openDay.click();
      await expect(analyze).toBeVisible();
      await page.route('**/api/auth/me', async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 500));
        await route.fallback();
      });
      await analyze.click();
      await expect(page).toHaveURL(`${dayUrl}&analysis=person`);
      await page.getByRole('button', { name: '一覧' }).click();
      await expect(page).toHaveURL('/shifts/manage?department=ski');
      await expect(openDay).toBeVisible();
      await page.unroute('**/api/auth/me');

      // 再読み込みでは分析の目印だけを外し、同じ日の画面を開き直す
      await openDay.click();
      await analyze.click();
      await expect(page).toHaveURL(`${dayUrl}&analysis=person`);
      await page.reload();
      await expect(page).toHaveURL(dayUrl);
      await expect(page.getByRole('tab', { name: '配置' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    },
  );

  test(
    '公開トグルの保存前の状態が、トグル・必要人数の一括設定・スマホの人別分析に反映される',
    {
      tag: '@smoke',
    },
    async ({ page }) => {
      test.setTimeout(60_000);
      await resetPublicationDraft();
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.clock.setFixedTime(`${BUSINESS_DATE}T09:00:00+09:00`);
      const publicationSwitch = page.getByRole('switch', { name: 'この枠をメンバーに公開' });
      // 状況エリアにも「未保存の変更」の文が出るため、件数の表示で未保存バーを特定する
      const unsavedBar = page.getByRole('region').filter({ hasText: /未保存(の変更)? \d+件/ });

      // PC: 配置も必要人数もない翌々日の枠で、一括設定の対象日数が手元の公開状態に追随する
      await page.goto('/shifts/manage?department=ski');
      const blankDay = Number(businessDateOffset(2).slice(8));
      await page
        .getByRole('button', {
          name: new RegExp(`${Number(BUSINESS_DATE.slice(5, 7))}月${blankDay}日.*の割り当てを編集`),
        })
        .click();
      await openWorkflowStatus(page);
      const bulkButton = page.getByRole('button', { name: '必要人数を一括設定' });
      const bulk = page.getByRole('dialog', { name: '必要人数を一括設定' });
      const bulkTargetCount = async () => {
        await bulkButton.click();
        const text = await bulk.getByText(/適用対象: \d+日/).innerText();
        await page.keyboard.press('Escape');
        await expect(bulk).toBeHidden();
        return Number(/\d+/.exec(text)?.[0]);
      };
      const editableCount = await bulkTargetCount();

      // 表示は固定ラベルとトグルだけで、切り替えてもトグルは動かない
      await expectFixedLabel(publicationSwitch);
      await expect(publicationSwitch).not.toBeChecked();
      const desktopPosition = await publicationSwitch.boundingBox();
      await publicationSwitch.click(ON_PUBLICATION_LABEL);
      await expect(publicationSwitch).toBeChecked();
      await expectFixedLabel(publicationSwitch);
      expect(await publicationSwitch.boundingBox()).toEqual(desktopPosition);
      await expect(unsavedBar).toContainText('未保存の変更 1件');
      expect(await bulkTargetCount()).toBe(editableCount - 1);
      await unsavedBar.getByRole('button', { name: '変更を保存' }).click();
      await expect(unsavedBar).toBeHidden();
      await expect(publicationSwitch).toBeChecked();
      await publicationSwitch.click(ON_PUBLICATION_LABEL);
      await expect(publicationSwitch).not.toBeChecked();
      await expect(unsavedBar).toContainText('未保存の変更 1件');
      expect(await bulkTargetCount()).toBe(editableCount);
      // 非公開に戻して保存し、再実行でも同じ初期状態から始められるようにする
      await unsavedBar.getByRole('button', { name: '変更を保存' }).click();
      await expect(unsavedBar).toBeHidden();

      // スマホ: 人別分析の配置操作も手元の公開状態で切り替わる
      await page.setViewportSize({ width: 375, height: 667 });
      await page.goto(`/shifts/manage?department=ski&date=${BUSINESS_DATE}`);
      const placementTab = page.getByRole('tab', { name: '配置' });
      const analyze = page.getByRole('button', { name: '鈴木 次郎の分析を表示' }).first();
      const removeButton = page.getByRole('button', { name: /^鈴木 次郎を.*の配置から外す$/ });

      await expectFixedLabel(publicationSwitch);
      await expect(publicationSwitch).not.toBeChecked();
      const mobilePosition = await publicationSwitch.boundingBox();
      await publicationSwitch.click(ON_PUBLICATION_LABEL);
      await expect(publicationSwitch).toBeChecked();
      await expectFixedLabel(publicationSwitch);
      expect(await publicationSwitch.boundingBox()).toEqual(mobilePosition);
      await expect(unsavedBar).toContainText('未保存 1件');
      await analyze.click();
      await expect(removeButton).toBeDisabled();

      // 候補者から分析を開いていても、「一覧」は1回で一覧へ出る
      await page.getByRole('button', { name: '一覧' }).click();
      await expect(page).toHaveURL('/shifts/manage?department=ski');
      await expect(page.getByRole('heading', { name: 'スキーのシフト管理' })).toBeVisible();
      await unsavedBar.getByRole('button', { name: '変更を保存' }).click();
      await expect(unsavedBar).toBeHidden();
      await page.goto(`/shifts/manage?department=ski&date=${BUSINESS_DATE}`);
      await expect(publicationSwitch).toBeChecked();
      await publicationSwitch.click(ON_PUBLICATION_LABEL);
      await expect(publicationSwitch).not.toBeChecked();
      await expect(unsavedBar).toContainText('未保存 1件');
      await page.setViewportSize({ width: 320, height: 640 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(0);
      await page.screenshot({ path: test.info().outputPath('pending-320.png') });
      await page.setViewportSize({ width: 375, height: 667 });
      await page.screenshot({ path: test.info().outputPath('pending-375.png') });
      await analyze.click();
      await expect(removeButton).toBeEnabled();
      await placementTab.click();
      await expect(publicationSwitch).not.toBeChecked();
    },
  );
});
