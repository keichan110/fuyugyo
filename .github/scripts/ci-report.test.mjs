import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  buildCiReport,
  buildReactDoctorRecord,
  COMMENT_LIMIT,
  fetchJobLinks,
  jobDefinitions,
  LEGACY_MARKERS,
  loadReportData,
  REPORT_MARKER,
  upsertComment,
} from './ci-report.mjs';
import { STEP_SCHEMA } from './ci-step.mjs';
import { COVERAGE_DATA_SCHEMA } from './coverage-report.mjs';

const sha = 'a'.repeat(40);
const env = {
  CI_HEAD_SHA: sha,
  GITHUB_REPOSITORY: 'example/app',
  GITHUB_RUN_ID: '100',
  GITHUB_RUN_ATTEMPT: '1',
  GITHUB_SERVER_URL: 'https://github.com',
  GITHUB_EVENT_NAME: 'pull_request',
  PR_NUMBER: '7',
};

/** ステップの記録を作る */
function record(job, id, overrides = {}) {
  return {
    schema: STEP_SCHEMA,
    job,
    id,
    name: id,
    command: `pnpm run ${id}`,
    status: 'success',
    exitCode: 0,
    durationMs: 2000,
    sha,
    runId: '100',
    runAttempt: 1,
    diagnostics: [],
    failedTests: [],
    outputTail: '',
    outputTruncated: false,
    ...overrides,
  };
}

/** テストの集約ジョブ（`test`）の診断を記録する、実行ジョブごとのステップ */
const testRecordJobs = {
  'test-scripts': ['node-test', 'seed-migrate', 'seed-auth', 'seed-demo'],
  'test-vitest': ['coverage-test'],
};

/** ステップを記録する実行ジョブ。`jobs` を持たない定義は同名のジョブが記録する */
function recordJobOf(definition, stepId) {
  if (definition.id !== 'test') return definition.id;
  return Object.keys(testRecordJobs).find((job) => testRecordJobs[job].includes(stepId));
}

/** 全ステップが成功した状態のデータ */
function successData() {
  const steps = new Map();
  for (const definition of jobDefinitions) {
    for (const step of definition.steps) {
      const job = recordJobOf(definition, step.id);
      steps.set(`${job}/${step.id}`, record(job, step.id));
    }
  }
  steps.set(
    'react-doctor/scan',
    record('react-doctor', 'scan', {
      reactDoctor: { score: 100, errorCount: 0, warningCount: 0, fixedCount: 0, error: null },
    }),
  );
  const coverage = {
    schema: COVERAGE_DATA_SCHEMA,
    sha,
    rows: [
      {
        label: 'src 全体',
        fileCount: 3,
        pcts: { lines: 60, statements: 60, functions: 60, branches: 60 },
        thresholds: { lines: 50 },
      },
    ],
    uncoveredBranchFiles: [],
  };
  return { steps, coverage, problems: [] };
}

const allSuccess = Object.fromEntries(jobDefinitions.map((job) => [job.id, { result: 'success' }]));

test('すべて成功: 状態表・カバレッジを出し、失敗の詳細は出さない', () => {
  const { json, comment, summary } = buildCiReport({ data: successData(), needs: allSuccess, env });
  assert.equal(json.status, 'success');
  assert.equal(comment.split('\n')[0], REPORT_MARKER);
  assert.match(comment, /Quality Check の結果: ✅ すべて成功/);
  assert.match(comment, /### テストカバレッジ/);
  assert.doesNotMatch(comment, /失敗・要確認の詳細/);
  // Summary には目印とメタを付けない
  assert.doesNotMatch(summary, /fuyugyo-ci-report/);
  assert.equal(json.schema, 'fuyugyo-ci-report/v1');
});

test('失敗: ファイル・行・ルール・エラー原文・再現コマンド・ログへのリンクを出す', () => {
  const data = successData();
  data.steps.set(
    'static/lint',
    record('static', 'lint', {
      status: 'failure',
      exitCode: 1,
      command: 'pnpm run lint',
      diagnostics: [
        {
          file: 'src/a.ts',
          line: 12,
          column: 3,
          rule: 'no-var',
          severity: 'error',
          message: 'Unexpected var, use let or const instead',
        },
      ],
      outputTail: 'src/a.ts\n  12:3  error  Unexpected var, use let or const instead  no-var',
    }),
  );
  const { json, comment } = buildCiReport({
    data,
    needs: { ...allSuccess, static: { result: 'failure' } },
    env,
    jobLinks: {
      static: { url: 'https://github.com/example/app/actions/runs/100/job/9', stepNumber: 6 },
    },
  });
  assert.equal(json.status, 'failure');
  assert.match(comment, /❌ 失敗あり（1 ジョブ）/);
  assert.match(comment, /`src\/a\.ts:12:3`/);
  assert.match(comment, /`no-var`/);
  assert.match(comment, /Unexpected var, use let or const instead/);
  assert.match(comment, /再現コマンド: `pnpm run lint`/);
  assert.match(
    comment,
    /\(https:\/\/github\.com\/example\/app\/actions\/runs\/100\/job\/9#step:6:1\)/,
  );
  assert.match(comment, /エラー出力/);
});

test('失敗テスト: 位置・名前・プロジェクト・エラー原文を出す', () => {
  const data = successData();
  data.steps.set(
    'e2e/smoke',
    record('e2e', 'smoke', {
      status: 'failure',
      exitCode: 1,
      failedTests: [
        {
          name: 'ログイン › 成功する',
          file: 'e2e/smoke/login.e2e.ts',
          line: 12,
          project: 'mobile-chromium',
          message: 'Error: expect(locator).toBeVisible() failed',
        },
      ],
      counts: { failed: 1, passed: 3 },
    }),
  );
  const { comment } = buildCiReport({
    data,
    needs: { ...allSuccess, e2e: { result: 'failure' } },
    env,
  });
  assert.match(comment, /`e2e\/smoke\/login\.e2e\.ts:12`/);
  assert.match(comment, /\[mobile-chromium\]/);
  assert.match(comment, /expect\(locator\)\.toBeVisible\(\) failed/);
});

test('ジョブが失敗しているのに診断データが無い場合は、その旨とログを示す（診断欠落）', () => {
  const data = successData();
  for (const step of jobDefinitions.find((job) => job.id === 'test').steps) {
    data.steps.delete(`${recordJobOf({ id: 'test' }, step.id)}/${step.id}`);
  }
  data.coverage = null;
  const { json, comment } = buildCiReport({
    data,
    needs: { ...allSuccess, test: { result: 'failure' } },
    env,
  });
  assert.equal(json.status, 'failure');
  assert.match(comment, /失敗したステップの診断データがありません/);
  assert.match(comment, /カバレッジを計測できていません/);
});

test('テストは並列の実行ジョブの診断とカバレッジを 1 つのレポートにまとめ、失敗した実行ジョブのログを示す', () => {
  const data = successData();
  data.steps.set(
    'test-scripts/node-test',
    record('test-scripts', 'node-test', {
      status: 'failure',
      exitCode: 1,
      command: 'pnpm run test:scripts',
      failedTests: [
        { name: 'worktree › 競合する', file: 'scripts/worktree-lock.test.mjs', line: 4 },
      ],
    }),
  );
  data.steps.set(
    'test-vitest/coverage-test',
    record('test-vitest', 'coverage-test', {
      status: 'failure',
      exitCode: 1,
      command: 'pnpm run test:vitest:coverage',
      failedTests: [{ name: 'API › 失敗する', file: 'test/api.test.ts', line: 9 }],
    }),
  );
  const { json, comment } = buildCiReport({
    data,
    needs: { ...allSuccess, test: { result: 'failure' } },
    env,
    jobLinks: {
      test: { url: 'https://github.com/example/app/actions/runs/100/job/1', stepNumber: 3 },
      'test-scripts': {
        url: 'https://github.com/example/app/actions/runs/100/job/2',
        stepNumber: 4,
      },
      'test-vitest': {
        url: 'https://github.com/example/app/actions/runs/100/job/3',
        stepNumber: 5,
      },
    },
  });
  assert.equal(json.status, 'failure');
  // 両方の診断が同じコメントに載り、コメントは 1 件分（目印は先頭の 1 つだけ）
  assert.match(comment, /`scripts\/worktree-lock\.test\.mjs:4`/);
  assert.match(comment, /`test\/api\.test\.ts:9`/);
  assert.match(comment, /再現コマンド: `pnpm run test:scripts`/);
  assert.match(comment, /再現コマンド: `pnpm run test:vitest:coverage`/);
  assert.equal(comment.split(REPORT_MARKER).length - 1, 1);
  // カバレッジもテストの実行ジョブの記録から出る
  assert.match(comment, /### テストカバレッジ/);
  // 各診断のログは、集約ジョブ（test）ではなく失敗した実行ジョブへ案内する
  assert.match(comment, /job\/2#step:4:1/);
  assert.match(comment, /job\/3#step:5:1/);
  assert.doesNotMatch(comment, /job\/1/);
  const test = json.jobs.find((job) => job.id === 'test');
  assert.deepEqual(
    test.steps.map((step) => [step.id, step.logs?.url?.slice(-1)]),
    [
      ['node-test', '2'],
      ['seed-migrate', '2'],
      ['seed-auth', '2'],
      ['seed-demo', '2'],
      ['coverage-test', '3'],
    ],
  );
});

test('テストの実行ジョブの一方の記録だけが欠けたら、そのステップを取得漏れにする', () => {
  const data = successData();
  data.steps.delete('test-vitest/coverage-test');
  data.coverage = null;
  const { json, comment } = buildCiReport({
    data,
    needs: { ...allSuccess, test: { result: 'failure' } },
    env,
  });
  const statuses = Object.fromEntries(
    json.jobs.find((job) => job.id === 'test').steps.map((step) => [step.id, step.status]),
  );
  assert.equal(statuses['node-test'], 'success');
  assert.equal(statuses['coverage-test'], 'missing');
  assert.match(comment, /未実行、または診断データが欠けています/);
});

test('集約ジョブ名の記録は実行ジョブとして扱わず、未知のステップも実行ジョブから拾う', () => {
  const data = successData();
  // 想定外のステップは、記録元の実行ジョブが集約対象のときだけ末尾に加える
  data.steps.set('test-vitest/extra', record('test-vitest', 'extra', { name: '追加の検証' }));
  data.steps.set('other-job/extra', record('other-job', 'extra'));
  const { json } = buildCiReport({ data, needs: allSuccess, env });
  const ids = json.jobs.find((job) => job.id === 'test').steps.map((step) => step.id);
  assert.equal(ids.at(-1), 'extra');
  assert.equal(ids.filter((id) => id === 'extra').length, 1);
});

test('成功したジョブの記録が欠けたら、成功と見なさず「一部取得できていない」にする', () => {
  const data = successData();
  data.steps.delete('static/lint');
  const { json, comment } = buildCiReport({ data, needs: allSuccess, env });
  assert.equal(json.status, 'incomplete');
  assert.match(comment, /⚠️ 失敗はないが、一部の結果を取得できていない/);
  assert.match(comment, /診断データが見つかりません/);
});

test('別コミットの記録・前回の試行の失敗記録は採用しない（古いデータで上書きしない）', () => {
  const data = successData();
  data.steps.set('static/lint', record('static', 'lint', { sha: 'b'.repeat(40) }));
  data.steps.set('static/format', record('static', 'format', { status: 'failure', exitCode: 1 }));
  data.coverage = { ...data.coverage, sha: 'b'.repeat(40) };
  const { json, comment } = buildCiReport({ data, needs: allSuccess, env });
  const statuses = Object.fromEntries(
    json.jobs.find((job) => job.id === 'static').steps.map((step) => [step.id, step.status]),
  );
  assert.equal(statuses.lint, 'stale');
  assert.equal(statuses.format, 'stale');
  assert.equal(json.status, 'incomplete');
  assert.match(comment, /別のコミット（bbbbbbb）の記録のため採用しません/);
  assert.match(comment, /前回の試行の記録が残っている可能性/);
  assert.match(comment, /別のコミットの計測値のため採用しません/);
});

test('skip・キャンセル・結果なしを成功にしない', () => {
  const { json } = buildCiReport({
    data: { steps: new Map(), coverage: null, problems: [] },
    needs: {
      static: { result: 'skipped' },
      test: { result: 'cancelled' },
      e2e: {},
      'react-doctor': { result: 'failure' },
    },
    env,
  });
  assert.equal(json.status, 'failure');
  const results = Object.fromEntries(json.jobs.map((job) => [job.id, job.result]));
  assert.deepEqual(results, {
    static: 'skipped',
    test: 'cancelled',
    e2e: 'missing',
    'react-doctor': 'failure',
  });
});

test('読み込めなかったデータは問題として表示し、成功にしない', () => {
  const data = successData();
  data.problems = ['x.json を JSON として読み込めませんでした'];
  const { json, comment } = buildCiReport({ data, needs: allSuccess, env });
  assert.equal(json.status, 'incomplete');
  assert.match(comment, /診断データの取得状況/);
  assert.match(comment, /x\.json を JSON として読み込めませんでした/);
});

test('外部由来の文字列で表・コードブロックを壊さない', () => {
  const data = successData();
  data.steps.set(
    'static/lint',
    record('static', 'lint', {
      status: 'failure',
      exitCode: 1,
      diagnostics: [
        {
          file: 'src/weird|name.ts',
          line: 1,
          rule: 'a|b',
          severity: 'error',
          message: 'bad | pipe @someone ``` fence',
        },
      ],
      outputTail: '```\n@someone <script>alert(1)</script>\n```',
    }),
  );
  const { comment } = buildCiReport({
    data,
    needs: { ...allSuccess, static: { result: 'failure' } },
    env,
  });
  const tableRow = comment.split('\n').find((line) => line.includes('weird'));
  // 表の行は列数が変わらない（セル内の | は逃がされている）。4 列 = 区切り 5 個
  assert.equal(tableRow.replace(/\\\|/g, '').split('|').length, 6);
  // コードブロックの区切りは偶数個で閉じている
  assert.equal((comment.match(/^`{3,}$/gm) ?? []).length % 2, 0);
});

test('コメントは上限に収め、省略したことを示す。Summary は上限が広い', () => {
  const data = successData();
  data.steps.set(
    'static/lint',
    record('static', 'lint', {
      status: 'failure',
      exitCode: 1,
      diagnostics: Array.from({ length: 500 }, (_, index) => ({
        file: `src/file${index}.ts`,
        line: index + 1,
        rule: 'rule',
        severity: 'error',
        message: 'x'.repeat(250),
      })),
      outputTail: 'y'.repeat(12_000),
    }),
  );
  const { comment, summary } = buildCiReport({
    data,
    needs: { ...allSuccess, static: { result: 'failure' } },
    env,
  });
  assert.ok(comment.length <= COMMENT_LIMIT, `コメント ${comment.length} 文字`);
  assert.ok(summary.length > comment.length);
  assert.match(comment, /他 480 件はログを参照/);
  assert.match(summary, /他 400 件はログを参照/);
});

test('React Doctor: 成功でも warning があれば指摘を折りたたみで残す', () => {
  const data = successData();
  data.steps.set(
    'react-doctor/scan',
    record('react-doctor', 'scan', {
      diagnostics: [
        {
          file: 'src/A.tsx',
          line: 3,
          rule: 'react-doctor/no-array-index-as-key',
          severity: 'warning',
          message: 'Avoid index keys',
          help: 'Use a stable id',
        },
      ],
      reactDoctor: { score: 98, errorCount: 0, warningCount: 1, fixedCount: 0, error: null },
    }),
  );
  const { comment } = buildCiReport({ data, needs: allSuccess, env });
  assert.match(comment, /スコア 98 · error 0 件 · warning 1 件/);
  assert.match(comment, /React Doctor の指摘（warning 1 件）/);
  assert.match(comment, /Use a stable id/);
});

test('React Doctor の JSON レポートを記録に変換する（差分診断・error・スキップ・失敗）', () => {
  const report = {
    schemaVersion: 2,
    ok: true,
    mode: 'baseline',
    directory: '/repo',
    diff: { baseBranch: 'main' },
    baseline: { newCount: 1, fixedCount: 2 },
    projects: [
      {
        directory: '/repo',
        scannedFileCount: 3,
        skippedCheckReasons: { 'dead-code': 'unavailable' },
        diagnostics: [
          {
            filePath: 'src/A.tsx',
            line: 3,
            column: 5,
            plugin: 'react-doctor',
            rule: 'no-effect',
            severity: 'error',
            title: 'Effect',
            message: 'Do not do that',
            help: 'Do this',
          },
        ],
      },
    ],
    summary: {
      errorCount: 1,
      warningCount: 0,
      affectedFileCount: 1,
      totalDiagnosticCount: 1,
      score: 90,
    },
    elapsedMilliseconds: 1234,
  };
  const result = buildReactDoctorRecord(report, env);
  assert.equal(result.status, 'failure');
  assert.deepEqual(result.diagnostics[0], {
    file: 'src/A.tsx',
    line: 3,
    column: 5,
    rule: 'react-doctor/no-effect',
    severity: 'error',
    message: 'Do not do that',
    help: 'Do this',
  });
  assert.equal(result.reactDoctor.totalIssues, 1);
  assert.equal(result.reactDoctor.fixedCount, 2);
  assert.deepEqual(result.reactDoctor.incompleteChecks, ['dead-code']);

  const skipped = buildReactDoctorRecord(
    {
      schemaVersion: 3,
      ok: true,
      diff: {},
      projects: [{ scannedFileCount: 0, diagnostics: [] }],
      summary: { totalDiagnosticCount: 0 },
    },
    env,
  );
  assert.equal(skipped.reactDoctor.skipped, true);
  assert.equal(skipped.status, 'success');

  const failed = buildReactDoctorRecord(
    { schemaVersion: 3, ok: false, projects: [], error: { message: 'boom' } },
    env,
  );
  assert.equal(failed.status, 'failure');
  assert.equal(failed.reactDoctor.error, 'boom');
});

test('データの読み込み: 壊れたファイル・未知の形式を問題として残す', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ci-data-'));
  try {
    writeFileSync(join(dir, 'static--lint.json'), JSON.stringify(record('static', 'lint')));
    writeFileSync(join(dir, 'broken.json'), '{ not json');
    writeFileSync(join(dir, 'other.json'), JSON.stringify({ schema: 'unknown' }));
    writeFileSync(join(dir, 'ignored.txt'), 'x');
    writeFileSync(
      join(dir, 'test--coverage.json'),
      JSON.stringify({ schema: COVERAGE_DATA_SCHEMA, rows: [], uncoveredBranchFiles: [] }),
    );
    const data = loadReportData(dir);
    assert.deepEqual([...data.steps.keys()], ['static/lint']);
    assert.ok(data.coverage);
    assert.equal(data.problems.length, 2);
    assert.match(data.problems.join('\n'), /broken\.json/);
    assert.match(data.problems.join('\n'), /other\.json は未対応の形式/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.match(loadReportData(join(tmpdir(), 'ci-data-not-exists')).problems[0], /ディレクトリ/);
});

test('ジョブのログ URL: 失敗したステップの番号を取り、取得失敗は空にして続行する', async () => {
  const links = await fetchJobLinks(
    async (path) => {
      assert.match(path, /actions\/runs\/100\/jobs\?per_page=100&filter=latest/);
      return {
        jobs: [
          {
            name: 'static',
            html_url: 'https://github.com/example/app/actions/runs/100/job/1',
            steps: [
              { number: 1, conclusion: 'success' },
              { number: 4, conclusion: 'failure' },
            ],
          },
        ],
      };
    },
    'example/app',
    '100',
  );
  assert.deepEqual(links, {
    static: { url: 'https://github.com/example/app/actions/runs/100/job/1', stepNumber: 4 },
  });
  const error = console.error;
  console.error = () => {};
  try {
    const failing = async () => {
      throw new Error('403');
    };
    assert.deepEqual(await fetchJobLinks(failing, 'example/app', '100'), {});
  } finally {
    console.error = error;
  }
});

/** コメント API を模したフェイク */
function commentApi({ headSha = sha, comments = [] } = {}) {
  const calls = [];
  const api = async (path, method = 'GET', data) => {
    calls.push({ path, method, data });
    if (path === 'repos/example/app/pulls/7') return { head: { sha: headSha } };
    if (path.startsWith('repos/example/app/issues/7/comments?')) return comments;
    return {};
  };
  return { api, calls };
}

const meta = { sha, runId: '100', runAttempt: 1 };
const bot = { login: 'github-actions[bot]' };
const metaLine = (value) => `<!-- fuyugyo-ci-report:meta ${JSON.stringify(value)} -->`;
const body = `${REPORT_MARKER}\n本文`;
const target = { repository: 'example/app', prNumber: 7, body, meta };

test('コメント: 無ければ作成し、あれば同じコメントを更新する', async () => {
  const created = commentApi();
  assert.deepEqual(await upsertComment({ ...target, api: created.api }), { action: 'created' });
  assert.ok(created.calls.some((call) => call.method === 'POST' && call.data.body === body));

  const updated = commentApi({
    comments: [
      { id: 5, user: bot, body: `${REPORT_MARKER}\n${metaLine({ ...meta, runId: '99' })}` },
    ],
  });
  assert.deepEqual(await upsertComment({ ...target, api: updated.api }), { action: 'updated' });
  assert.ok(
    updated.calls.some((call) => call.method === 'PATCH' && call.path.endsWith('/comments/5')),
  );
});

test('コメント: 旧カバレッジコメントを引き継いで 1 件にし、重複と他人のコメントは触らない', async () => {
  const { api, calls } = commentApi({
    comments: [
      { id: 1, user: bot, body: `${LEGACY_MARKERS[0]}\n## テストカバレッジ` },
      { id: 2, user: { login: 'someone' }, body: `${REPORT_MARKER}\nなりすまし` },
      { id: 3, user: bot, body: `${LEGACY_MARKERS[0]}\n古い重複` },
    ],
  });
  assert.deepEqual(await upsertComment({ ...target, api }), { action: 'updated' });
  const patched = calls.filter((call) => call.method === 'PATCH').map((call) => call.path);
  assert.deepEqual(patched, ['repos/example/app/issues/comments/3']);
  const deleted = calls.filter((call) => call.method === 'DELETE').map((call) => call.path);
  assert.deepEqual(deleted, ['repos/example/app/issues/comments/1']);
});

test('コメント: PR の head が進んでいる古い実行は更新しない', async () => {
  const { api, calls } = commentApi({ headSha: 'c'.repeat(40) });
  const result = await upsertComment({ ...target, api });
  assert.equal(result.action, 'skipped');
  assert.match(result.reason, /head が ccccccc に進んでいる/);
  assert.ok(calls.every((call) => call.method === 'GET'));
});

test('コメント: 同じコミットでより新しい実行・試行の結果があれば上書きしない', async () => {
  for (const existing of [
    { ...meta, runId: '101', attempt: 1 },
    { ...meta, attempt: 2 },
  ]) {
    const { api, calls } = commentApi({
      comments: [{ id: 5, user: bot, body: `${REPORT_MARKER}\n${metaLine(existing)}` }],
    });
    const result = await upsertComment({ ...target, api });
    assert.equal(result.action, 'skipped');
    assert.ok(calls.every((call) => call.method === 'GET'));
  }
  // 同じ実行でも、より新しい試行の結果は更新する
  const { api } = commentApi({
    comments: [
      { id: 5, user: bot, body: `${REPORT_MARKER}\n${metaLine({ ...meta, attempt: 1 })}` },
    ],
  });
  const rerun = { ...target, api, meta: { ...meta, runAttempt: 2 } };
  assert.equal((await upsertComment(rerun)).action, 'updated');
});

test('fork の PR では Summary にコメント非投稿の理由を載せる', () => {
  const { summary } = buildCiReport({
    data: successData(),
    needs: allSuccess,
    env,
    commentSkippedReason: 'fork からの PR のため、PR コメントは投稿していません',
  });
  assert.match(summary, /fork からの PR のため/);
});
