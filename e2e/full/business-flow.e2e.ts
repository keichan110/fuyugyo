import {
  availabilityListResponseSchema,
  availabilityListSchema,
} from '../../src/features/availabilities/schema.ts';
import { shiftListSchema } from '../../src/features/shifts/schema.ts';
import { authStatePath } from '../fixtures/auth-state.ts';
import { readBusinessShifts, resetBusinessData } from '../fixtures/business-data.ts';
import {
  BUSINESS_DATE,
  BUSINESS_DATE_LABEL,
  BUSINESS_MONTH,
  businessDateOffset,
} from '../fixtures/business-date.ts';
import { blockExternalRequests } from '../fixtures/network.ts';
import { expect, test } from '../fixtures/test.ts';
import { E2E_LINKED_INSTRUCTOR_IDS } from '../fixtures/users.ts';

/**
 * 公開トグルは「公開」の文字の位置を押す。
 * WebKit では透明な input が全体に広がり、中央がスイッチとの境目に当たるとクリックできないため。
 */
const ON_PUBLICATION_LABEL = { position: { x: 8, y: 10 } };

test.use({ storageState: authStatePath('manager') });
test.beforeEach(async () => resetBusinessData());

// PR のスモークにも含め、下書き非表示・公開・本人確認の主要導線を毎回確認する。
test(
  '勤務可否の申告からシフトの新規作成・割当・公開・本人確認まで通る',
  { tag: '@smoke' },
  async ({ page, browser }) => {
    // 2ロールの複数画面を通すため、単一操作のテストより長い実行枠を確保する。
    test.setTimeout(60_000);
    // 端末・baseURL等はPlaywrightが現在のテスト設定から継承し、認証状態だけを変更する。
    const member = await browser.newContext({
      storageState: authStatePath('member'),
    });
    try {
      await blockExternalRequests(member);
      const memberPage = await member.newPage();
      await memberPage.clock.setFixedTime(`${businessDateOffset(-1)}T09:00:00+09:00`);
      await page.clock.setFixedTime(`${BUSINESS_DATE}T09:00:00+09:00`);

      // 自社APIをモックせず、申告した状態とメモがD1に保存されることを確認する。
      await memberPage.goto(`/availabilities?month=${BUSINESS_MONTH}`);
      // 回答依頼の対象日には補足が付くため、どちらの表示でも同じ編集可能日を選ぶ。
      const requestLabel = '(?:（回答依頼の対象日）)?';
      const availabilityDay = memberPage.getByRole('button', {
        name: new RegExp(`^${BUSINESS_DATE_LABEL}${requestLabel}$`),
      });
      await availabilityDay.click();
      await memberPage.getByRole('combobox', { name: '状態', exact: true }).click();
      await memberPage.getByRole('option', { name: '勤務可', exact: false }).click();
      await memberPage.getByRole('textbox', { name: 'メモ', exact: true }).fill('E2E勤務希望');
      await memberPage.getByRole('button', { name: '反映', exact: true }).click();
      await memberPage.getByRole('button', { name: '変更を保存', exact: true }).click();
      await expect(memberPage.getByText('未保存の変更')).toBeHidden();
      await memberPage.reload();
      await expect(availabilityDay).toHaveAttribute('data-availability', 'AVAILABLE');
      const range = { from: BUSINESS_DATE, to: BUSINESS_DATE };
      const own = await member.request.get('/api/availabilities/me', { params: range });
      expect(own.ok()).toBe(true);
      expect(availabilityListResponseSchema.parse(await own.json()).availabilities).toContainEqual({
        instructorId: E2E_LINKED_INSTRUCTOR_IDS.member,
        date: BUSINESS_DATE,
        type: 'AVAILABLE',
        note: 'E2E勤務希望',
      });
      const visibleToManager = await page.request.get('/api/availabilities', { params: range });
      expect(visibleToManager.ok()).toBe(true);
      expect(availabilityListSchema.parse(await visibleToManager.json())).toContainEqual({
        instructorId: E2E_LINKED_INSTRUCTOR_IDS.member,
        date: BUSINESS_DATE,
        type: 'AVAILABLE',
        note: 'E2E勤務希望',
      });

      await page.goto('/shifts/manage?department=ski');
      const editDay = page.getByRole('button', {
        name: new RegExp(`${Number(BUSINESS_DATE.slice(5, 7))}/20.*の割り当てを編集`),
      });
      await editDay.click();
      await expect(page.getByRole('checkbox', { name: '鈴木 次郎' })).toHaveAccessibleDescription(
        /E2E勤務希望/,
      );
      await page.getByRole('checkbox', { name: '鈴木 次郎' }).check();
      // 日の画面には保存がないため、一覧へ戻って保存する
      await page.getByRole('button', { name: '一覧' }).click();
      await page.getByRole('button', { name: '下書きを保存' }).click();
      await expect(page.getByRole('button', { name: '下書きを保存' })).toBeHidden();
      // リロードしても保存が残る
      await page.reload();
      await editDay.click();
      await expect(page.getByRole('checkbox', { name: '鈴木 次郎' })).toBeChecked();
      // 一覧へ戻って、同じ日をもう一度開ける
      await page.getByRole('button', { name: '一覧' }).click();
      await editDay.click();
      await expect(page.getByRole('checkbox', { name: '鈴木 次郎' })).toBeChecked();

      // 画面操作の結果が、公開前は下書きとして保存されている。
      expect(await readBusinessShifts()).toEqual([
        { status: 'DRAFT', instructorId: E2E_LINKED_INSTRUCTOR_IDS.member },
      ]);

      // 公開前のAPIと画面の両方で、MEMBERへ下書きを漏らさない。
      const query = { dateFrom: BUSINESS_DATE, dateTo: BUSINESS_DATE };
      const beforePublish = await member.request.get('/api/shifts', { params: query });
      expect(beforePublish.ok()).toBe(true);
      expect(shiftListSchema.parse(await beforePublish.json())).toEqual([]);
      await memberPage.goto(`/shifts?date=${BUSINESS_DATE}`);
      await expect(
        memberPage.getByRole('heading', { name: 'シフト表', exact: true }),
      ).toBeVisible();
      await expect(memberPage.getByRole('button', { name: /一般レッスン.*鈴木 次郎/ })).toHaveCount(
        0,
      );

      // トグルは保存するまで反映されない
      await page
        .getByRole('switch', { name: 'この枠をメンバーに公開' })
        .click(ON_PUBLICATION_LABEL);
      await expect(page.getByRole('switch', { name: 'この枠をメンバーに公開' })).toBeChecked();
      expect(await readBusinessShifts()).toEqual([
        { status: 'DRAFT', instructorId: E2E_LINKED_INSTRUCTOR_IDS.member },
      ]);
      await page.getByRole('button', { name: '一覧' }).click();
      await page.getByRole('button', { name: '変更を保存' }).click();
      await expect(page.getByRole('button', { name: '変更を保存' })).toBeHidden();
      expect(await readBusinessShifts()).toEqual([
        { status: 'PUBLISHED', instructorId: E2E_LINKED_INSTRUCTOR_IDS.member },
      ]);
      const published = await member.request.get('/api/shifts', { params: query });
      expect(published.ok()).toBe(true);
      expect(shiftListSchema.parse(await published.json())).toEqual([
        expect.objectContaining({
          status: 'PUBLISHED',
          assignedInstructorIds: [E2E_LINKED_INSTRUCTOR_IDS.member],
        }),
      ]);
      await memberPage.reload();
      await expect(
        memberPage.getByRole('button', { name: /一般レッスン.*鈴木 次郎/ }),
      ).toBeVisible();
      await memberPage.goto(`/availabilities?month=${BUSINESS_MONTH}`);
      await expect(
        memberPage.getByRole('button', {
          name: new RegExp(
            `^${BUSINESS_DATE_LABEL}（公開済みシフトのため編集不可）${requestLabel}$`,
          ),
        }),
      ).toBeDisabled();
    } finally {
      await member.close();
    }
  },
);
