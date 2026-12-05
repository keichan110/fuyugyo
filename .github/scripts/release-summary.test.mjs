import assert from 'node:assert/strict';
import test from 'node:test';

import { STEP_SCHEMA } from './ci-step.mjs';
import { buildE2eSummary, buildFinalSummary } from './release-summary.mjs';

const sha = 'd'.repeat(40);
const env = {
  GITHUB_REPOSITORY: 'example/app',
  GITHUB_RUN_ID: '555',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_SERVER_URL: 'https://github.com',
  RELEASE_TAG: 'v2026.12.05',
  RELEASE_SHA: sha,
  RELEASE_URL: 'https://github.com/example/app/releases/tag/v2026.12.05',
  RELEASE_DRAFT: 'true',
};

/** E2E のステップ記録を作る */
function e2eRecord(overrides = {}) {
  return {
    schema: STEP_SCHEMA,
    job: 'e2e',
    id: 'release-e2e',
    name: 'release-e2e',
    command: 'pnpm run test:e2e:release',
    status: 'success',
    exitCode: 0,
    durationMs: 95_000,
    diagnostics: [],
    failedTests: [],
    counts: { passed: 24 },
    outputTail: '',
    outputTruncated: false,
    ...overrides,
  };
}

test('E2E 成功: タグ・SHA・件数を示し、承認待ちと以降の流れを案内する', () => {
  const summary = buildE2eSummary({ record: e2eRecord(), env });
  assert.match(summary, /リリース E2E の結果（承認前）: ✅ 成功/);
  assert.match(
    summary,
    /\[v2026\.12\.05\]\(https:\/\/github\.com\/example\/app\/releases\/tag\/v2026\.12\.05\)/,
  );
  assert.match(summary, new RegExp(`\`${sha}\``));
  assert.match(summary, /passed 24/);
  assert.match(summary, /1分35秒/);
  assert.match(summary, /production` の承認を待っています/);
  assert.match(summary, /D1 マイグレーション → Worker デプロイ → ヘルスチェック → リリース公開/);
});

test('ブラウザ別 E2E の成功: 対象を示し、全ブラウザの成功を承認条件として案内する', () => {
  const summary = buildE2eSummary({
    record: e2eRecord(),
    env: { ...env, E2E_PROJECT: 'mobile-webkit' },
  });
  assert.match(summary, /E2E の結果（mobile-webkit）（承認前）/);
  assert.match(summary, /全ブラウザの検証が成功すると `production` の承認に進みます/);
  assert.doesNotMatch(summary, /承認を待っています/);
});

test('E2E 失敗: 失敗テスト・エラー原文を示し、デプロイしない（本番は未変更）と明記する', () => {
  const summary = buildE2eSummary({
    record: e2eRecord({
      status: 'failure',
      exitCode: 1,
      counts: { failed: 1, passed: 23 },
      failedTests: [
        {
          name: 'ログイン › 成功する',
          file: 'e2e/full/login.e2e.ts',
          line: 12,
          project: 'mobile-webkit',
          message: 'Error: expect(locator).toBeVisible() failed',
        },
      ],
      outputTail: 'Error: expect(locator).toBeVisible() failed',
    }),
    env,
  });
  assert.match(summary, /❌ 失敗/);
  assert.match(summary, /`e2e\/full\/login\.e2e\.ts:12`/);
  assert.match(summary, /\[mobile-webkit\]/);
  assert.match(summary, /expect\(locator\)\.toBeVisible\(\) failed/);
  assert.match(summary, /本番は変更されていません/);
  assert.match(summary, /エラー出力/);
});

test('E2E の記録が無い場合は「実行されていない可能性」を示し、成功にしない', () => {
  const summary = buildE2eSummary({ record: undefined, env });
  assert.match(summary, /⚠️ データなし/);
  assert.match(summary, /本番へのデプロイは開始されません/);
});

/** 全工程が成功した `needs` */
function successNeeds(overrides = {}) {
  return {
    prepare: { result: 'success' },
    build: { result: 'success' },
    e2e: { result: 'success' },
    deploy: {
      result: 'success',
      outputs: {
        verify: 'success',
        credentials: 'success',
        secrets: 'success',
        migrate: 'success',
        deploy: 'success',
      },
    },
    'health-check': { result: 'success' },
    release: { result: 'success' },
    ...overrides,
  };
}

/** 状態表から、工程名の行を取り出す */
function row(summary, name) {
  return summary.split('\n').find((line) => line.startsWith(`| ${name} |`));
}

test('完了: 各工程の個別状態とタグ・SHA を示す', () => {
  const summary = buildFinalSummary({ needs: successNeeds(), env });
  assert.match(summary, /✅ リリースが完了しました/);
  assert.match(summary, /D1 マイグレーションを適用し、Worker をデプロイ済み/);
  for (const name of [
    '候補の準備',
    'ビルド',
    'E2E（全件）',
    'デプロイ前の確認',
    'D1 マイグレーション',
    'Worker デプロイ',
    'ヘルスチェック',
    'リリース公開',
  ]) {
    assert.match(row(summary, name), /✅ 成功/, `${name} が成功になっていません`);
  }
  assert.match(summary, new RegExp(sha));
  assert.doesNotMatch(summary, /次に確認すること/);
});

test('E2E 失敗: deploy は未開始で、本番は変更されていない', () => {
  const summary = buildFinalSummary({
    needs: {
      ...successNeeds({
        e2e: { result: 'failure' },
        deploy: { result: 'skipped', outputs: {} },
        'health-check': { result: 'skipped' },
        release: { result: 'skipped' },
      }),
    },
    env,
  });
  assert.match(summary, /❌ リリースは完了していません/);
  assert.match(summary, /本番は変更されていません/);
  assert.match(row(summary, 'E2E（全件）'), /❌ 失敗/);
  assert.match(row(summary, 'D1 マイグレーション'), /⏭️ スキップ.*未開始/);
  assert.match(row(summary, 'Worker デプロイ'), /⏭️ スキップ/);
});

test('D1 は適用済みで Worker デプロイが失敗: 旧 Worker が新スキーマのままである旨と手順書を示す', () => {
  const summary = buildFinalSummary({
    needs: successNeeds({
      deploy: {
        result: 'failure',
        outputs: {
          verify: 'success',
          credentials: 'success',
          secrets: 'success',
          migrate: 'success',
          deploy: 'failure',
        },
      },
      'health-check': { result: 'skipped' },
      release: { result: 'skipped' },
    }),
    env,
  });
  assert.match(row(summary, 'D1 マイグレーション'), /✅ 成功/);
  assert.match(row(summary, 'Worker デプロイ'), /❌ 失敗/);
  assert.match(row(summary, 'ヘルスチェック'), /⏭️ スキップ/);
  assert.match(summary, /旧 Worker が新スキーマのまま稼働している状態/);
  assert.match(summary, /docs\/settings\/database-migration-deployment\.md/);
  assert.match(summary, /次に確認すること/);
});

test('D1 マイグレーション失敗: ロールバックの範囲と Worker 未デプロイを示す', () => {
  const summary = buildFinalSummary({
    needs: successNeeds({
      deploy: {
        result: 'failure',
        outputs: {
          verify: 'success',
          credentials: 'success',
          secrets: 'success',
          migrate: 'failure',
          deploy: 'skipped',
        },
      },
      'health-check': { result: 'skipped' },
      release: { result: 'skipped' },
    }),
    env,
  });
  assert.match(row(summary, 'D1 マイグレーション'), /❌ 失敗/);
  assert.match(row(summary, 'Worker デプロイ'), /⏭️ スキップ/);
  assert.match(summary, /失敗した migration は Wrangler がロールバックします/);
});

test('ヘルスチェック失敗: デプロイ済みだが未公開で、ロールバック判断を促す', () => {
  const summary = buildFinalSummary({
    needs: successNeeds({
      'health-check': { result: 'failure' },
      release: { result: 'skipped' },
    }),
    env,
  });
  assert.match(row(summary, 'Worker デプロイ'), /✅ 成功/);
  assert.match(row(summary, 'ヘルスチェック'), /❌ 失敗/);
  assert.match(summary, /ロールバックの要否を判断/);
});

test('公開失敗: release ジョブだけ再実行できると案内する', () => {
  const summary = buildFinalSummary({
    needs: successNeeds({ release: { result: 'failure' } }),
    env,
  });
  assert.match(row(summary, 'リリース公開'), /❌ 失敗/);
  assert.match(summary, /`release` ジョブだけを再実行できます/);
});

test('公開済みリリースの再デプロイでは、公開を対象外として扱い、成功と判定する', () => {
  const summary = buildFinalSummary({
    needs: successNeeds({ release: { result: 'skipped' } }),
    env: { ...env, RELEASE_DRAFT: 'false' },
  });
  assert.match(row(summary, 'リリース公開'), /➖ 対象外/);
  assert.match(summary, /✅ リリースが完了しました/);
  assert.match(summary, /公開済みの再デプロイ/);
});

test('結果を取得できない工程は成功にしない', () => {
  const summary = buildFinalSummary({ needs: {}, env });
  assert.match(summary, /リリースは完了していません/);
  assert.match(row(summary, 'ビルド'), /⚠️ データなし/);
});

test('失敗した工程にはログへのリンクを付ける（失敗したステップがあればそこへ）', () => {
  const summary = buildFinalSummary({
    needs: successNeeds({ 'health-check': { result: 'failure' }, release: { result: 'skipped' } }),
    env,
    jobLinks: {
      'health-check': {
        url: 'https://github.com/example/app/actions/runs/555/job/77',
        stepNumber: 2,
      },
    },
  });
  assert.match(row(summary, 'ヘルスチェック'), /\/job\/77#step:2:1/);
  // 成功した工程にリンクは不要
  assert.doesNotMatch(row(summary, 'ビルド'), /\[ログ\]/);
});

test('並列 E2E が失敗したときはブラウザ別のジョブログを示す', () => {
  const summary = buildFinalSummary({
    needs: successNeeds({ e2e: { result: 'failure' }, deploy: { result: 'skipped' } }),
    env,
    jobLinks: {
      'e2e (mobile-chromium)': { url: 'https://github.com/example/app/actions/runs/555/job/81' },
      'e2e (mobile-webkit)': {
        url: 'https://github.com/example/app/actions/runs/555/job/82',
        stepNumber: 4,
      },
    },
  });
  const e2eRow = row(summary, 'E2E（全件）');
  assert.match(e2eRow, /mobile-chromium.*\/job\/81/);
  assert.match(e2eRow, /mobile-webkit.*\/job\/82#step:4:1/);
});
