import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import { parserNames } from './ci-diagnostics.mjs';
import { jobDefinitions } from './ci-report.mjs';

/**
 * ワークフロー YAML の記述から、PR・リリースの合否に関わる設定を読み取って検証する。
 * 実際の GitHub Actions の実行結果ではなく、記述が意図どおりかを固定するテスト。
 * YAML パーサを増やさないよう、このリポジトリのワークフローが使うインデント形式だけを読む。
 * コメントは除いたうえで、キーと値の構造（ジョブ・ステップ・with）として読む。
 * 複数行の値（`if`・`needs` の折り返しやブロックスカラー）など、読み取れない構文は
 * 見逃さずに失敗させる（危険な条件を足した変更が素通りしないようにするため）。
 */

const workflowsDir = new URL('../workflows/', import.meta.url);
const readWorkflow = (name) => readFileSync(new URL(name, workflowsDir), 'utf8');
const packageJsonUrl = new URL('../../package.json', import.meta.url);

/**
 * CI・リリースの合否を決める `package.json` の scripts を、期待する文字列と完全一致で固定する。
 * workflow は `pnpm run <script>` までしか固定できず、実際の中身（絞り込み・失敗の握りつぶし・
 * テストの入口の除去）はここで検証しないと素通りするため、実コマンドそのものを比較する。
 *
 * @param {Record<string, unknown>} scripts `package.json` の scripts
 */
function assertGateScripts(scripts) {
  const expected = {
    // 全件 E2E（Chromium とモバイル WebKit の全 project）。絞り込み・`|| true` を許さない。
    'test:e2e:release': 'tsx e2e/prepare.ts && E2E_BUILT=1 playwright test',
    'test:e2e:smoke': 'tsx e2e/prepare.ts && playwright test --grep @smoke',
    // ローカルの coverage は Node テスト（test:scripts）を先に必ず通し、その後に Vitest を実行する。
    'test:coverage': 'pnpm run test:scripts && pnpm run test:vitest:coverage',
    // CI の Vitest ジョブが Node テストと分けて実行する、カバレッジ計測と閾値判定の入口。
    'test:vitest:coverage': 'vitest run --coverage --testTimeout=20000',
    // Node テストの入口は migration・worktree 系（scripts）と workflow 系（.github/scripts）の両方。
    'test:scripts': 'node --test scripts/*.test.mjs .github/scripts/*.test.mjs',
  };
  for (const [name, command] of Object.entries(expected)) {
    assert.equal(scripts[name], command, `package.json の ${name} が想定と異なります`);
  }
}

const indentOf = (line) => line.length - line.trimStart().length;

/** 引用符の外にある `#` 以降（YAML のコメント）を除く。 */
function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quote !== null) {
      if (char === quote) quote = null;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

/** コメント・空行を除いた行の配列にする。 */
function codeLines(text) {
  return text
    .split('\n')
    .map(stripComment)
    .filter((line) => line.trim() !== '');
}

/**
 * 指定インデントのキーごとに、同じ行の値と配下の行を集める。
 * 同じインデントにキー以外の行（リスト項目など）や重複キーがあれば失敗させる。
 */
function parseMapping(lines, indent) {
  const map = new Map();
  let current = null;
  for (const line of lines) {
    const depth = indentOf(line);
    if (depth === indent) {
      const matched = /^([A-Za-z0-9_-]+):(?:\s+(.*))?$/.exec(line.trim());
      assert.ok(matched, `想定外の行: ${line}`);
      assert.ok(!map.has(matched[1]), `キーが重複しています: ${matched[1]}`);
      current = { value: (matched[2] ?? '').trim(), lines: [] };
      map.set(matched[1], current);
    } else {
      assert.ok(depth > indent && current !== null, `想定外のインデント: ${line}`);
      current.lines.push(line);
    }
  }
  return map;
}

/** 同じ行に収まる 1 行の値だけを返す。折り返し・ブロックスカラーは未対応として失敗させる。 */
function scalarOf(entry, label) {
  assert.ok(entry, `${label} がありません`);
  assert.equal(entry.lines.length, 0, `${label} が複数行です（未対応の構文）`);
  assert.ok(entry.value !== '' && !/^[|>][+-]?$/.test(entry.value), `${label} が複数行です`);
  return entry.value;
}

/** 1 行の値、またはブロックスカラーの本文（行ごとに前後の空白を除き改行で連結）を返す。 */
function textOf(entry, label) {
  assert.ok(entry, `${label} がありません`);
  if (/^[|>][+-]?$/.test(entry.value)) {
    return entry.lines.map((line) => line.trim()).join('\n');
  }
  assert.equal(entry.lines.length, 0, `${label} が想定外の複数行です`);
  return entry.value;
}

/** `jobs:` 直下のジョブ名から、ジョブ直下（インデント 4）のキーの対応を作る。 */
function parseJobs(text) {
  const lines = codeLines(text);
  const start = lines.findIndex((line) => line === 'jobs:');
  assert.notEqual(start, -1, 'jobs: がありません');
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (indentOf(line) === 0) break;
    body.push(line);
  }
  const jobs = new Map();
  for (const [name, entry] of parseMapping(body, 2)) {
    jobs.set(name, parseMapping(entry.lines, 4));
  }
  return jobs;
}

/** ジョブの `steps:` を、ステップごとのキー対応（`with` は別に展開）の配列にする。 */
function stepsOf(job) {
  const entry = job.get('steps');
  assert.ok(entry, 'steps がありません');
  const items = [];
  for (const line of entry.lines) {
    if (indentOf(line) === 6) {
      assert.ok(line.trimStart().startsWith('- '), `想定外のステップ行: ${line}`);
      // 先頭のキーも他のキーと同じインデント（8）にそろえて読む。
      items.push([`${' '.repeat(8)}${line.trimStart().slice(2)}`]);
    } else {
      assert.ok(items.length > 0, `想定外のステップ行: ${line}`);
      items.at(-1).push(line);
    }
  }
  return items.map((stepLines) => {
    const fields = parseMapping(stepLines, 8);
    const withEntry = fields.get('with');
    return { fields, with: withEntry ? parseMapping(withEntry.lines, 10) : new Map() };
  });
}

/** ステップのうち、条件に合う 1 件だけを返す（0 件・複数件は失敗）。 */
function findStep(job, label, predicate) {
  const matched = stepsOf(job).filter(predicate);
  assert.equal(matched.length, 1, `${label} が ${matched.length} 件あります`);
  return matched[0];
}

/** step の `run` の本文（1 行またはブロックスカラー）を返す。無ければ空文字。 */
const runTextOf = (step) => {
  const run = step.fields.get('run');
  return run ? textOf(run, 'run').trim() : '';
};

/**
 * 合否を決めるコマンドを CI レポート用の記録ラッパー（`ci-step.mjs`）経由で実行する形式。
 * ラッパーは出力と終了コードをそのままに記録だけを残すため、`--` の後ろのコマンドを実コマンドとして検証する。
 */
const stepWrapperPattern =
  /^node \.github\/scripts\/ci-step\.mjs --id ([a-z0-9-]+) --parser ([a-z]+) -- (.+)$/;

/** run の 1 行がラッパー形式なら `{ id, parser, command }` を返す。そうでなければ null */
function unwrapLine(line) {
  const matched = stepWrapperPattern.exec(line.trim());
  return matched ? { id: matched[1], parser: matched[2], command: matched[3] } : null;
}

/** step の run から、ラッパー経由で実行している記録対象を全て取り出す（複数行の run に対応） */
const wrappedCommandsOf = (step) => runTextOf(step).split('\n').map(unwrapLine).filter(Boolean);

/** step が実際に実行するコマンド。ラッパー形式なら `--` の後ろ、そうでなければ run の本文そのまま */
const gateCommandOf = (step) => unwrapLine(runTextOf(step))?.command ?? runTextOf(step);

/**
 * 検証 step（合否を判定する実行コマンド）が、実行省略・失敗無視で迂回されていないことを確かめる。
 * 実行コマンドが完全一致する step を 1 件に特定し（`|| true` などでコマンド自体が失敗を握りつぶす形も除く）、
 * `continue-on-error`（失敗の無視）が無いこと、`if`（実行の省略）が無いこと（`allowedIf` を渡した場合はその値と一致）を検証する。
 * 記録ラッパー経由の実行も、`--` の後ろのコマンドで同じ検証をする。
 */
function assertGateStep(job, label, command, allowedIf = null) {
  const step = findStep(job, label, (candidate) => gateCommandOf(candidate) === command);
  if (allowedIf === null) {
    assert.ok(!step.fields.has('if'), `${label} に if があり、実行が省略されうる`);
  } else {
    assert.equal(scalarOf(step.fields.get('if'), `${label} の if`), allowedIf);
  }
  assert.ok(
    !step.fields.has('continue-on-error'),
    `${label} が continue-on-error で失敗を無視する`,
  );
}

/** ジョブ内のラッパー経由の記録対象を、`id` の並びで返す */
const wrappedIdsOf = (job) =>
  stepsOf(job)
    .flatMap(wrappedCommandsOf)
    .map((wrapped) => wrapped.id)
    .sort();

/**
 * ジョブ直下と全 step に `continue-on-error` が無いことを確かめる（失敗してもジョブが success になる迂回の禁止）。
 * `allowedIfs` に無い step の `if` も許さない（`if: false` による実行省略の禁止）。
 * `allowedIfs` は `ジョブ名/step 名` から `if` の完全一致値への対応。
 */
function assertNoBypass(jobs, jobNames, allowedIfs) {
  const seen = new Set();
  for (const jobName of jobNames) {
    const job = jobs.get(jobName);
    assert.ok(job, `${jobName} ジョブがありません`);
    assert.ok(!job.has('continue-on-error'), `${jobName} ジョブが continue-on-error を持つ`);
    for (const step of stepsOf(job)) {
      const stepLabel = `${jobName}/${stepNameOf(step)}`;
      assert.ok(
        !step.fields.has('continue-on-error'),
        `${stepLabel} が continue-on-error で失敗を無視する`,
      );
      if (!step.fields.has('if')) continue;
      assert.ok(Object.hasOwn(allowedIfs, stepLabel), `${stepLabel} に想定外の if があります`);
      assert.equal(scalarOf(step.fields.get('if'), `${stepLabel} の if`), allowedIfs[stepLabel]);
      seen.add(stepLabel);
    }
  }
  // 許可リストに残った古い項目は、条件が消えたことの見落としになるため失敗させる。
  assert.deepEqual([...seen].sort(), Object.keys(allowedIfs).sort());
}

const usesOf = (step) => step.fields.get('uses')?.value ?? '';
const stepNameOf = (step) => step.fields.get('name')?.value ?? '';

/** ジョブ直下の `needs:` を配列で返す。 */
function needsOf(job) {
  return scalarOf(job.get('needs'), 'needs')
    .replace(/[[\]]/g, '')
    .split(',')
    .map((name) => name.trim());
}

/** ジョブ直下の `if:` を返す。無ければ null。 */
function conditionOf(job) {
  return job.has('if') ? scalarOf(job.get('if'), 'if') : null;
}

/**
 * GitHub Actions のジョブ開始条件を再現する。
 * `if` に状態関数（success/failure/always/cancelled）が無いジョブは暗黙の `success()` が付き、
 * `needs` がすべて success でなければ開始しない。`if` は
 * `needs.<job>.result == '<値>'` の `&&` 連結だけを許し、それ以外の式が混ざったら失敗させる。
 */
function jobStarts(job, results) {
  const condition = conditionOf(job);
  if (condition !== null) {
    assert.doesNotMatch(
      condition,
      /\b(always|failure|cancelled|success)\s*\(/,
      '状態関数を使う条件は依存ジョブの失敗・キャンセルを素通りさせうる',
    );
  }
  const implicitSuccess = needsOf(job).every((name) => results[name] === 'success');
  if (!implicitSuccess) return false;
  if (condition === null) return true;
  return condition.split('&&').every((clause) => {
    const matched = /^needs\.([a-z0-9-]+)\.result == '([a-z]+)'$/.exec(clause.trim());
    assert.ok(matched, `想定外の条件式: ${clause}`);
    return results[matched[1]] === matched[2];
  });
}

const release = readWorkflow('release.yml');
const releaseTop = parseMapping(codeLines(release), 0);
const releaseJobs = parseJobs(release);
const checkoutRef = (job, label) =>
  findStep(job, label, (step) => usesOf(step).startsWith('actions/checkout@')).with.get('ref')
    ?.value;

test('解析器: コメントと複数行の条件を実設定と取り違えない', () => {
  const sample = [
    'jobs:',
    '  a:',
    '    # if: always()',
    '    needs: x # [y]',
    "    if: needs.x.result == 'success'",
    '    steps:',
    '      # - name: Fake',
    '      #   run: pnpm run build',
    '      - name: Real',
    '        run: echo ok # pnpm run build',
    '  b:',
    '    needs: x',
    "    if: needs.x.result == 'success' &&",
    '      always()',
    '  c:',
    '    needs: x',
    '    if: >-',
    "      needs.x.result == 'success' || always()",
    '',
  ].join('\n');
  const jobs = parseJobs(sample);
  const a = jobs.get('a');
  assert.deepEqual(needsOf(a), ['x']);
  assert.equal(conditionOf(a), "needs.x.result == 'success'");
  assert.deepEqual(stepsOf(a).map(stepNameOf), ['Real']);
  assert.equal(stepsOf(a)[0].fields.get('run').value, 'echo ok');
  assert.throws(() => conditionOf(jobs.get('b')), /複数行/);
  assert.throws(() => conditionOf(jobs.get('c')), /複数行/);
  assert.throws(() => jobStarts(jobs.get('c'), { x: 'success' }), /複数行/);
});

test('外部アクションはすべてコミット SHA で固定されている', () => {
  const files = [
    ...readdirSync(workflowsDir).map((name) => ({
      path: `workflows/${name}`,
      text: readWorkflow(name),
    })),
    {
      path: 'actions/setup/action.yml',
      text: readFileSync(new URL('../actions/setup/action.yml', import.meta.url), 'utf8'),
    },
  ];
  let checked = 0;
  for (const { path, text } of files) {
    for (const line of codeLines(text)) {
      const matched = /^\s*(?:-\s*)?uses:\s*(\S+)/.exec(line);
      if (!matched || matched[1].startsWith('./')) continue;
      checked += 1;
      assert.match(
        matched[1],
        /@[0-9a-f]{40}$/,
        `${path}: ${matched[1]} が SHA 固定ではありません`,
      );
    }
  }
  assert.ok(checked > 0, '外部アクションが 1 件も見つかりません');
});

test('リリースは手動起動のみで、main 以外・実行中の取り消しを許さない', () => {
  const triggers = parseMapping(releaseTop.get('on').lines, 2);
  assert.deepEqual([...triggers.keys()], ['workflow_dispatch']);
  const prepareCondition = scalarOf(releaseJobs.get('prepare').get('if'), 'prepare の if');
  assert.doesNotMatch(prepareCondition, /\|\||\b(always|failure|cancelled)\s*\(/);
  assert.ok(
    prepareCondition
      .split('&&')
      .some((clause) => clause.trim() === "github.ref == 'refs/heads/main'"),
    'prepare が main 以外でも動きます',
  );
  const concurrency = parseMapping(releaseTop.get('concurrency').lines, 2);
  assert.equal(scalarOf(concurrency.get('group'), 'concurrency.group'), 'deploy-production');
  assert.equal(scalarOf(concurrency.get('cancel-in-progress'), 'cancel-in-progress'), 'false');
});

test('後続ジョブは prepare が採番した同じ SHA を検証・デプロイする', () => {
  for (const name of ['build', 'e2e', 'deploy', 'release']) {
    assert.equal(
      checkoutRef(releaseJobs.get(name), `${name} の checkout`),
      '${{ needs.prepare.outputs.sha }}',
      `${name} が採番した SHA を checkout していません`,
    );
  }
  assert.equal(checkoutRef(releaseJobs.get('prepare'), 'prepare の checkout'), '${{ github.sha }}');
});

test('build の成果物を e2e と deploy が同じ名前で受け取り、再ビルドしない', () => {
  const upload = findStep(
    releaseJobs.get('build'),
    'build の成果物保存',
    (step) =>
      usesOf(step).startsWith('actions/upload-artifact@') &&
      step.with.get('name')?.value === 'release-build',
  );
  assert.equal(scalarOf(upload.with.get('if-no-files-found'), 'if-no-files-found'), 'error');
  assert.equal(scalarOf(upload.with.get('include-hidden-files'), 'include-hidden-files'), 'true');
  assert.ok(
    textOf(upload.with.get('path'), 'path').split('\n').includes('.wrangler/deploy/config.json'),
    '保存対象に .wrangler/deploy/config.json がありません',
  );
  // 成果物の保存より先に e2e が始まらないよう、build への依存を固定する。
  assert.deepEqual([...needsOf(releaseJobs.get('e2e'))].sort(), ['build', 'prepare']);
  for (const name of ['e2e', 'deploy']) {
    const job = releaseJobs.get(name);
    findStep(
      job,
      `${name} の成果物受け取り`,
      (step) =>
        usesOf(step).startsWith('actions/download-artifact@') &&
        step.with.get('name')?.value === 'release-build',
    );
    for (const step of stepsOf(job)) {
      const run = step.fields.get('run');
      if (run)
        assert.doesNotMatch(
          textOf(run, 'run'),
          /pnpm run build|vite build/,
          `${name} が再ビルドしています`,
        );
    }
  }
  // 実行 step を 1 件に特定し、条件付き実行・失敗無視で迂回されていないことまで確かめる。
  const e2e = releaseJobs.get('e2e');
  const strategy = parseMapping(e2e.get('strategy').lines, 6);
  assert.equal(scalarOf(strategy.get('fail-fast'), 'E2E の fail-fast'), 'false');
  const matrix = parseMapping(strategy.get('matrix').lines, 8);
  assert.match(
    scalarOf(matrix.get('project'), 'E2E のプロジェクト'),
    /^(?:\[mobile-chromium, mobile-webkit\]|\['\*'\])$/,
  );
  const command = 'pnpm run test:e2e:release --project "$E2E_PROJECT"';
  assertGateStep(e2e, 'e2e の全件 E2E', command);
  const runner = findStep(e2e, 'ブラウザごとの E2E', (step) => gateCommandOf(step) === command);
  assert.equal(
    scalarOf(parseMapping(runner.fields.get('env').lines, 10).get('E2E_PROJECT'), 'E2E_PROJECT'),
    '${{ matrix.project }}',
  );
  assertGateStep(releaseJobs.get('build'), 'build のビルド', 'pnpm run build');
});

test('deploy は build と全件 E2E が success のときだけ開始する（失敗・skip・キャンセルで止まる）', () => {
  const deploy = releaseJobs.get('deploy');
  assert.deepEqual([...needsOf(deploy)].sort(), ['build', 'e2e', 'prepare']);
  const environment = parseMapping(deploy.get('environment').lines, 6);
  assert.equal(scalarOf(environment.get('name'), 'environment.name'), 'production');

  const statuses = ['success', 'failure', 'skipped', 'cancelled'];
  let started = 0;
  for (const prepare of statuses) {
    for (const build of statuses) {
      for (const e2e of statuses) {
        const starts = jobStarts(deploy, { prepare, build, e2e });
        const allSuccess = [prepare, build, e2e].every((value) => value === 'success');
        assert.equal(
          starts,
          allSuccess,
          `prepare=${prepare} build=${build} e2e=${e2e} で deploy の開始可否が想定と異なります`,
        );
        if (starts) started += 1;
      }
    }
  }
  assert.equal(started, 1);
});

test('health-check と公開は deploy・health-check の成功後にだけ進む', () => {
  assert.equal(jobStarts(releaseJobs.get('health-check'), { deploy: 'success' }), true);
  for (const deploy of ['failure', 'skipped', 'cancelled']) {
    assert.equal(jobStarts(releaseJobs.get('health-check'), { deploy }), false);
  }
  const publish = releaseJobs.get('release');
  assert.deepEqual([...needsOf(publish)].sort(), ['deploy', 'health-check', 'prepare']);
  // 公開の `if` は prepare の出力（ドラフトの有無）だけで、依存ジョブの状態は暗黙の success() に任せる。
  assert.equal(conditionOf(publish), "needs.prepare.outputs.draft == 'true'");
});

test('E2E の失敗トレース保存は失敗時のみで、deploy の判定に影響しない', () => {
  const traces = findStep(
    releaseJobs.get('e2e'),
    'E2E の失敗トレース保存',
    (step) => stepNameOf(step) === 'Upload failed E2E traces',
  );
  assert.equal(scalarOf(traces.fields.get('if'), 'トレース保存の if'), 'failure()');
  assert.ok(usesOf(traces).startsWith('actions/upload-artifact@'));
  assert.equal(
    traces.with.get('name')?.value,
    "release-playwright-results-${{ matrix.project == '*' && 'all' || matrix.project }}",
  );
  for (const step of stepsOf(releaseJobs.get('deploy'))) {
    assert.notEqual(step.with.get('name')?.value, 'release-playwright-results');
  }
});

test('リリースの全ジョブ・全 step は失敗無視・実行省略で迂回されていない', () => {
  assert.ok(!releaseTop.has('continue-on-error'));
  assertNoBypass(releaseJobs, [...releaseJobs.keys()], {
    'e2e/Upload failed E2E traces': 'failure()',
    // 結果の表示だけの step。失敗・skip 時も出すが、deploy の開始条件には関与しない
    'e2e/Summarize E2E result': '${{ !cancelled() }}',
  });
  // build・e2e が条件付きで skip されると、検証せず deploy 側の判定だけに頼ることになる。
  for (const name of ['build', 'e2e']) {
    assert.ok(!releaseJobs.get(name).has('if'), `${name} に if があります`);
  }
  assertGateStep(
    releaseJobs.get('prepare'),
    'prepare のリリース test',
    'node --test .github/scripts/release.test.mjs',
  );
  assertGateStep(
    releaseJobs.get('deploy'),
    'deploy の候補検証',
    'node .github/scripts/release.mjs verify',
  );
  assertGateStep(
    releaseJobs.get('deploy'),
    'deploy の migration 適用',
    'pnpm exec wrangler d1 migrations apply fuyugyo --remote',
  );
});

/** step の `env` の各行を 1 つの文字列にする（無ければ空文字） */
const readWorkflowStepEnv = (step) =>
  (step.fields.get('env')?.lines ?? []).map((line) => line.trim()).join('\n');

test('PR の必須ジョブは静的チェック・並列テスト・テストの集約・スモーク E2E・React Doctor を実行する', () => {
  const jobs = parseJobs(readWorkflow('quality-check.yml'));
  assert.deepEqual([...jobs.keys()].sort(), [
    'e2e',
    'react-doctor',
    'report',
    'static',
    'test',
    'test-scripts',
    'test-vitest',
  ]);
  // 必須ジョブ全体が skip されるとチェックが成功扱いになりうるため、ジョブ直下の if も許さない。
  // 例外は集約ジョブ `test`（依存の失敗・skip でも必ず実行して判定する）で、条件は別のテストで固定する。
  for (const name of ['static', 'test-scripts', 'test-vitest', 'e2e', 'react-doctor']) {
    assert.ok(!jobs.get(name).has('if'), `${name} ジョブに if があります`);
  }
  const notCancelled = "${{ !cancelled() && steps.setup.outcome == 'success' }}";
  const always = '${{ !cancelled() }}';
  assertNoBypass(jobs, ['static', 'test-scripts', 'test-vitest', 'test', 'e2e', 'react-doctor'], {
    'static/Run ESLint': notCancelled,
    'static/Check Prettier formatting': notCancelled,
    'static/Build application': notCancelled,
    'static/Security audit': notCancelled,
    'static/Upload report data': always,
    'test-scripts/Verify local dev seed': notCancelled,
    'test-scripts/Upload report data': always,
    'test-vitest/Build coverage report':
      "${{ !cancelled() && hashFiles('coverage/coverage-summary.json') != '' }}",
    'test-vitest/Upload report data': always,
    'e2e/Install Playwright browser': "steps.playwright-cache.outputs.cache-hit != 'true'",
    'e2e/Install Playwright system dependencies':
      "steps.playwright-cache.outputs.cache-hit == 'true'",
    'e2e/Upload E2E traces': 'failure()',
    'e2e/Upload report data': always,
    'react-doctor/Setup Node.js for report': always,
    'react-doctor/Collect React Doctor report': always,
    'react-doctor/Upload report data': always,
  });
  // 静的チェックの後続 step は前段の失敗後も実行するための条件（キャンセル時と setup 失敗時は止まる）だけを許す。
  for (const [command, job, condition] of [
    ['pnpm run typecheck', 'static', null],
    ['pnpm run lint', 'static', notCancelled],
    ['pnpm run format:check', 'static', notCancelled],
    ['pnpm exec vite build', 'static', notCancelled],
    ['pnpm audit --audit-level=moderate --ignore-unfixable', 'static', notCancelled],
    ['pnpm run test:scripts', 'test-scripts', null],
    ['pnpm run test:vitest:coverage', 'test-vitest', null],
    ['pnpm run test:e2e:smoke', 'e2e', null],
  ]) {
    assertGateStep(jobs.get(job), `${job} の ${command}`, command, condition);
  }
  // 表示だけを担うジョブは、テストの合否判定を持たない。
  for (const step of stepsOf(jobs.get('report'))) {
    assert.doesNotMatch(runTextOf(step), /pnpm (run )?(test|exec playwright)/);
  }
});

test('Node テストと Vitest は別ジョブで並列に実行し、Node テストを二重に回さない', () => {
  const jobs = parseJobs(readWorkflow('quality-check.yml'));
  // 並列実行のため、2 つのテストジョブは互いにも集約ジョブにも依存しない（集約が後から依存する）。
  for (const name of ['test-scripts', 'test-vitest']) {
    assert.ok(!jobs.get(name).has('needs'), `${name} が他のジョブを待っています`);
  }
  // どの CI ジョブも、Node テストを含むローカル用の test:coverage・test は実行しない。
  const gateCommands = [...jobs.values()].flatMap((job) => stepsOf(job).map(gateCommandOf));
  for (const command of gateCommands) {
    assert.doesNotMatch(command, /pnpm run test(:coverage)?$/, `二重実行になる: ${command}`);
  }
  // Node テストは test-scripts だけ、Vitest は test-vitest だけが実行する。
  const countOf = (command) => gateCommands.filter((candidate) => candidate === command).length;
  assert.equal(countOf('pnpm run test:scripts'), 1);
  assert.equal(countOf('pnpm run test:vitest:coverage'), 1);
  // seed の検証（合否に反映する記録ステップ）は、テストの集約対象のジョブにある。
  assert.deepEqual(wrappedIdsOf(jobs.get('test-scripts')), [
    'node-test',
    'seed-auth',
    'seed-demo',
    'seed-migrate',
  ]);
  assert.deepEqual(wrappedIdsOf(jobs.get('test-vitest')), ['coverage-test']);
  // 記録は実行ジョブごとに別の成果物にして、同名の成果物の上書き合いを避ける。
  const artifactOf = (name) =>
    findStep(
      jobs.get(name),
      `${name} の記録の保存`,
      (step) => stepNameOf(step) === 'Upload report data',
    ).with.get('name').value;
  assert.equal(artifactOf('test-scripts'), 'report-data-test-scripts');
  assert.equal(artifactOf('test-vitest'), 'report-data-test-vitest');
});

/** 集約ジョブ `test` の判定 step を、与えた依存ジョブの結果で実行して終了コードを返す。 */
function runTestGate(job, results) {
  const step = findStep(
    job,
    '集約ジョブの判定',
    (candidate) => stepNameOf(candidate) === 'Require every test job to succeed',
  );
  const env = {};
  for (const line of readWorkflowStepEnv(step).split('\n')) {
    const matched = /^([A-Z_]+): \$\{\{ needs\.([a-z-]+)\.result \}\}$/.exec(line);
    assert.ok(matched, `想定外の env: ${line}`);
    env[matched[1]] = results[matched[2]] ?? '';
  }
  return spawnSync('bash', ['-e', '-c', runTextOf(step)], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8',
  });
}

test('テストの集約ジョブ `test` は両方が success のときだけ成功する（失敗・skip・キャンセル・結果なしは失敗）', () => {
  const jobs = parseJobs(readWorkflow('quality-check.yml'));
  const gate = jobs.get('test');
  // 必須チェック名の `test` を保ち、両方の実行ジョブの完了後に判定する。
  assert.deepEqual([...needsOf(gate)].sort(), ['test-scripts', 'test-vitest']);
  assert.ok(!gate.has('continue-on-error'));
  assert.ok(!gate.has('name'), '必須チェック名が test から変わります');
  // 依存の失敗・skip・キャンセルでも実行する。暗黙の success() だと集約ジョブ自体が skip され、必須チェックを素通りしうる。
  assert.equal(scalarOf(gate.get('if'), 'test の if'), '${{ always() }}');
  // 判定 step は常に実行し、失敗を無視しない（assertNoBypass が if・continue-on-error なしを検証する）。
  const statuses = ['success', 'failure', 'skipped', 'cancelled', ''];
  let succeeded = 0;
  for (const scripts of statuses) {
    for (const vitest of statuses) {
      const result = runTestGate(gate, { 'test-scripts': scripts, 'test-vitest': vitest });
      const bothSuccess = scripts === 'success' && vitest === 'success';
      assert.equal(
        result.status === 0,
        bothSuccess,
        `test-scripts=${scripts || '(なし)'} test-vitest=${vitest || '(なし)'} の判定が想定と異なります\n${result.stderr}${result.stdout}`,
      );
      if (result.status === 0) succeeded += 1;
    }
  }
  assert.equal(succeeded, 1);
  // 集約ジョブはテストを実行せず、依存パッケージも導入しない。
  for (const step of stepsOf(gate)) {
    assert.doesNotMatch(runTextOf(step), /\b(pnpm|npm|npx)\b|vitest run|node --test/);
    assert.ok(!usesOf(step).startsWith('./'), 'test が依存を導入しています');
  }
});

test('React Doctor は固定した公式 action を error 基準・差分診断で独立ジョブとして実行し、独自の投稿を無効にする', () => {
  const doctor = parseJobs(readWorkflow('quality-check.yml')).get('react-doctor');
  const action = findStep(doctor, 'React Doctor action', (step) =>
    usesOf(step).startsWith('millionco/react-doctor@'),
  );
  // SHA 固定は「外部アクションはすべてコミット SHA で固定」のテストが検証する。更新時にこのテストを直さずに済むよう、版は固定しない。
  assert.match(usesOf(action), /^millionco\/react-doctor@[0-9a-f]{40}$/);
  assert.ok(!action.fields.has('if'), 'React Doctor の実行が省略されうる');
  assert.ok(!action.fields.has('continue-on-error'), 'React Doctor の失敗を無視している');
  assert.equal(scalarOf(action.with.get('blocking'), 'blocking'), 'error');
  // scope を指定しない（既定の changed = PR が導入した指摘だけを診断する差分診断）。
  assert.ok(!action.with.has('scope'), 'scope が指定されています（差分診断が変わる）');
  // 公式の PR コメント・インラインコメント・コミットステータスは、report ジョブの集約と重複するため無効にする。
  for (const key of ['comment', 'review-comments', 'commit-status']) {
    assert.equal(scalarOf(action.with.get(key), key), 'false', `${key} が無効になっていません`);
  }
  // 差分診断にはマージベースまでの履歴が必要。
  const checkout = findStep(doctor, 'React Doctor の checkout', (step) =>
    usesOf(step).startsWith('actions/checkout@'),
  );
  assert.equal(scalarOf(checkout.with.get('fetch-depth'), 'fetch-depth'), '0');
  // 診断の明細は、固定した action の JSON レポートから取得する。
  const collect = findStep(
    doctor,
    'React Doctor の明細取得',
    (step) => stepNameOf(step) === 'Collect React Doctor report',
  );
  assert.match(runTextOf(collect), /react-doctor-report-\$GITHUB_RUN_ID\.json/);
});

test('書き込み権限は report ジョブだけが持ち、依存パッケージを導入しない', () => {
  const text = readWorkflow('quality-check.yml');
  const top = parseMapping(codeLines(text), 0);
  const topPermissions = parseMapping(top.get('permissions').lines, 2);
  assert.deepEqual(
    [...topPermissions.entries()].map(([k, v]) => [k, v.value]),
    [['contents', 'read']],
  );
  const jobs = parseJobs(text);
  for (const [name, job] of jobs) {
    if (!job.has('permissions')) continue;
    const permissions = parseMapping(job.get('permissions').lines, 6);
    const writes = [...permissions.entries()].filter(([, value]) => value.value === 'write');
    if (name !== 'report') {
      assert.deepEqual(writes, [], `${name} ジョブが書き込み権限を持ちます`);
    }
  }
  const report = jobs.get('report');
  assert.deepEqual(
    [...parseMapping(report.get('permissions').lines, 6)].map(([k, v]) => [k, v.value]),
    [
      ['contents', 'read'],
      ['actions', 'read'],
      ['pull-requests', 'write'],
    ],
  );
  // 全ジョブの完了後に、キャンセル以外の全ての結果（失敗・skip を含む）で集約する。
  // テストの診断は test-scripts・test-vitest が記録し、集約ジョブ `test` の完了後に読める（`test` が両方を待つ）。
  assert.deepEqual([...needsOf(report)].sort(), ['e2e', 'react-doctor', 'static', 'test']);
  assert.equal(scalarOf(report.get('if'), 'report の if'), '${{ !cancelled() }}');
  assert.ok(!report.has('continue-on-error'));
  // 失敗を無視してよいのは、取得に失敗してもレポートを作る診断データのダウンロードだけ。
  const ignored = stepsOf(report).filter((step) => step.fields.has('continue-on-error'));
  assert.deepEqual(ignored.map(stepNameOf), ['Download report data']);
  for (const step of stepsOf(report)) {
    assert.doesNotMatch(runTextOf(step), /pnpm (install|exec)|npm (ci|install)/);
    assert.ok(!usesOf(step).startsWith('./.github/actions/setup'), 'report が依存を導入しています');
  }
  // fork の PR ではコメントを投稿しない（読み取り専用トークンで失敗するため、同一リポジトリの PR に限る）。
  const comment = findStep(
    report,
    'PR コメントの投稿',
    (step) => stepNameOf(step) === 'Post or update PR comment',
  );
  const condition = scalarOf(comment.fields.get('if'), 'コメント投稿の if');
  assert.match(condition, /github\.event_name == 'pull_request'/);
  assert.match(
    condition,
    /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/,
  );
  // 古い実行・再実行で記録が混ざらないよう、アップロードは同名の成果物を最新に置き換える。
  for (const [name, job] of jobs) {
    for (const step of stepsOf(job)) {
      if (
        usesOf(step).startsWith('actions/upload-artifact@') &&
        String(step.with.get('name')?.value).startsWith('report-data-')
      ) {
        assert.equal(
          scalarOf(step.with.get('overwrite'), `${name} の overwrite`),
          'true',
          `${name} の記録が再実行で置き換わりません`,
        );
      }
    }
  }
});

test('ワークフローで記録するステップは、レポート集約の期待リストと一致する', () => {
  const jobs = parseJobs(readWorkflow('quality-check.yml'));
  for (const definition of jobDefinitions.filter((job) => job.id !== 'react-doctor')) {
    // 診断を記録する実行ジョブ（既定は同名のジョブ）に分かれていても、全体で期待と一致する。
    const recordJobs = definition.jobs ?? [definition.id];
    for (const name of recordJobs) {
      assert.ok(jobs.has(name), `${definition.id} の記録ジョブ ${name} がありません`);
    }
    assert.deepEqual(
      recordJobs.flatMap((name) => wrappedIdsOf(jobs.get(name))).sort(),
      definition.steps.map((step) => step.id).sort(),
      `${definition.id} の記録ステップが集約側の期待と異なります`,
    );
  }
  // 解析器の種類は実在するものだけ。
  for (const job of jobs.values()) {
    for (const step of stepsOf(job)) {
      for (const wrapped of wrappedCommandsOf(step)) {
        assert.ok(parserNames.includes(wrapped.parser), `未知の解析器: ${wrapped.parser}`);
      }
    }
  }
  // Release の E2E も記録ステップで、集約側（release-summary.mjs）が読む id と一致する。
  assert.deepEqual(wrappedIdsOf(releaseJobs.get('e2e')), ['release-e2e']);
});

test('Release の Summary は deploy の各工程の結果を出力として受け取り、他のジョブの開始条件に関与しない', () => {
  const deploy = releaseJobs.get('deploy');
  const outputs = parseMapping(deploy.get('outputs').lines, 6);
  const expected = {
    verify: 'verify',
    credentials: 'credentials',
    secrets: 'secrets',
    migrate: 'migrate',
    deploy: 'deploy',
  };
  for (const [key, id] of Object.entries(expected)) {
    assert.equal(scalarOf(outputs.get(key), key), `\${{ steps.${id}.outcome }}`);
    const step = findStep(
      deploy,
      `deploy の ${id}`,
      (candidate) => candidate.fields.get('id')?.value === id,
    );
    assert.ok(step, `${id} の step がありません`);
  }
  const summary = releaseJobs.get('summary');
  assert.ok(summary, 'summary ジョブがありません');
  assert.deepEqual([...needsOf(summary)].sort(), [
    'build',
    'deploy',
    'e2e',
    'health-check',
    'prepare',
    'release',
  ]);
  // 失敗・skip・キャンセルでも出すが、prepare が動かなかった実行では出さない。
  assert.equal(
    scalarOf(summary.get('if'), 'summary の if'),
    "${{ always() && needs.prepare.result != 'skipped' }}",
  );
  // 他のどのジョブも summary に依存しない（合否・開始条件に影響しない）。
  for (const [name, job] of releaseJobs) {
    if (job.has('needs')) {
      assert.ok(!needsOf(job).includes('summary'), `${name} が summary に依存しています`);
    }
  }
  // 本番の認証情報を扱わない。
  for (const step of stepsOf(summary)) {
    for (const entry of step.with.values()) {
      assert.doesNotMatch(entry.value, /secrets\./);
    }
    assert.doesNotMatch(readWorkflowStepEnv(step), /secrets\./);
  }
});

test('package.json の合否判定スクリプトは絞り込み・握りつぶし・入口の除去をされていない', () => {
  const { scripts } = JSON.parse(readFileSync(packageJsonUrl, 'utf8'));
  assertGateScripts(scripts);
  // 実ファイルを元に危険な書き換えを作り、すべて検出できることを確かめる。
  const mutations = {
    '全件 E2E を smoke へ絞る': {
      'test:e2e:release': `${scripts['test:e2e:release']} --grep @smoke`,
    },
    '全件 E2E を `|| true` で握りつぶす': {
      'test:e2e:release': `${scripts['test:e2e:release']} || true`,
    },
    '全件 E2E の project を絞る': {
      'test:e2e:release': `${scripts['test:e2e:release']} --project=chromium`,
    },
    'smoke の失敗を握りつぶす': { 'test:e2e:smoke': `${scripts['test:e2e:smoke']} || true` },
    'coverage から Node テストを外す': {
      'test:coverage': 'pnpm run test:vitest:coverage',
    },
    'coverage から Vitest を外す': { 'test:coverage': 'pnpm run test:scripts' },
    'Vitest の coverage を外す': { 'test:vitest:coverage': 'vitest run --testTimeout=20000' },
    'Node テストから scripts を外す': { 'test:scripts': 'node --test .github/scripts/*.test.mjs' },
    'Node テストから .github/scripts を外す': { 'test:scripts': 'node --test scripts/*.test.mjs' },
  };
  for (const [label, override] of Object.entries(mutations)) {
    assert.throws(() => assertGateScripts({ ...scripts, ...override }), `${label}を検出できません`);
  }
  // 対象スクリプトが欠けた場合も通さない。
  const { 'test:e2e:release': _removed, ...withoutRelease } = scripts;
  assert.throws(() => assertGateScripts(withoutRelease));
});
