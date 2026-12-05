import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

import { reportDir, STEP_SCHEMA } from './ci-step.mjs';
import { COVERAGE_DATA_SCHEMA, renderCoverageSection } from './coverage-report.mjs';
import {
  cell,
  codeBlock,
  fitMarkdown,
  formatDuration,
  inlineCode,
  link,
  shortSha,
  statusLabel,
  table,
  truncateTail,
} from './report-markdown.mjs';

/**
 * Quality Check の結果を 1 つのレポートに集約する。
 * 各ジョブが残した構造化データ（`ci-step.mjs` の記録・カバレッジ・React Doctor の診断）と、
 * `needs` のジョブ結果から、PR の sticky コメント・Actions Summary・再利用できる JSON を作る。
 * ジョブの合否は常に `needs` の結果を正とし、データは詳細の表示にだけ使う
 * （データが欠けても成功に見せず、古いデータで失敗を上書きもしない）。
 */

/** sticky コメントを探して上書きするための目印。本文の先頭行に置く */
export const REPORT_MARKER = '<!-- fuyugyo-ci-report -->';

/** 旧カバレッジコメントの目印。見つけたら同じコメントを引き継いで 1 件に統合する */
export const LEGACY_MARKERS = ['<!-- fuyugyo-coverage-report -->'];

/** 集約結果 JSON の形式名 */
export const REPORT_SCHEMA = 'fuyugyo-ci-report/v1';

/** コメント（GitHub の上限は 65,536 文字）と Actions Summary（同 1 MiB）に収める上限 */
export const COMMENT_LIMIT = 60_000;
export const SUMMARY_LIMIT = 900_000;

/**
 * 集約対象のジョブと、各ジョブが記録するはずのステップ。
 * ここに無い記録は「想定外のステップ」として末尾に追加し、ここにあるのに記録が無いものは「データなし」にする。
 * ワークフローのステップ ID とは `release-workflow.test.mjs` が一致を検証する。
 *
 * `id` は `needs` の合否を読むジョブ名（PR の必須チェック名）。診断を記録する実行ジョブがこれと異なるときは
 * `jobs` に実行ジョブ名を列挙する（既定は `id` 自身）。ステップの ID は実行ジョブに依存せず、
 * 診断の記録を `jobs` のどの実行ジョブからでも ID で引くため、ジョブの分割・統合は `jobs` の変更だけで済む。
 */
export const jobDefinitions = [
  {
    id: 'static',
    title: '静的チェック',
    steps: [
      { id: 'typecheck', title: '型チェック' },
      { id: 'lint', title: 'ESLint' },
      { id: 'format', title: 'Prettier' },
      { id: 'build', title: 'ビルド' },
      { id: 'audit', title: 'セキュリティ監査' },
    ],
  },
  {
    id: 'test',
    title: 'テスト',
    // `test` は 2 つの実行ジョブの結果を集約する合否専用のジョブで、診断は実行ジョブ側が記録する
    jobs: ['test-scripts', 'test-vitest'],
    coverage: true,
    steps: [
      { id: 'node-test', title: 'Node テスト' },
      { id: 'seed-migrate', title: '開発 seed: migrate' },
      { id: 'seed-auth', title: '開発 seed: auth' },
      { id: 'seed-demo', title: '開発 seed: demo' },
      { id: 'coverage-test', title: 'Vitest（カバレッジ付き）' },
    ],
  },
  { id: 'e2e', title: 'E2E スモーク', steps: [{ id: 'smoke', title: 'スモーク' }] },
  { id: 'react-doctor', title: 'React Doctor', steps: [{ id: 'scan', title: '診断' }] },
];

/** カバレッジ・React Doctor を含め、集約側が読み取る記録ファイルの名前 */
export const COVERAGE_FILE = 'test-vitest--coverage.json';

const jobResults = new Set(['success', 'failure', 'cancelled', 'skipped']);

/**
 * データ置き場のディレクトリから、ステップの記録とカバレッジを読み込む。
 * 壊れたファイル・未知の形式は取り除き、`problems` に理由を残す（黙って無視しない）。
 *
 * @param {string} dir
 * @returns {{ steps: Map<string, object>, coverage: object|null, problems: string[] }}
 */
export function loadReportData(dir) {
  const steps = new Map();
  let coverage = null;
  const problems = [];
  let names = [];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.json'));
  } catch {
    problems.push('診断データのディレクトリを読み込めませんでした');
  }
  for (const name of names.sort()) {
    let data;
    try {
      data = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch {
      problems.push(`${name} を JSON として読み込めませんでした`);
      continue;
    }
    if (data?.schema === STEP_SCHEMA && data.job && data.id) {
      steps.set(`${data.job}/${data.id}`, data);
    } else if (data?.schema === COVERAGE_DATA_SCHEMA) {
      coverage = data;
    } else {
      problems.push(`${name} は未対応の形式です`);
    }
  }
  return { steps, coverage, problems };
}

/**
 * 1 つのステップの状態を決める。ジョブ全体の結果と矛盾する記録（別コミット・前回の試行の残り）は
 * 採用せず「古いデータ」にする。
 */
function resolveStep(definition, record, { result, sha }) {
  if (!record) {
    return {
      ...definition,
      status: result === 'skipped' ? 'skipped' : 'missing',
      note:
        result === 'success'
          ? '診断データが見つかりません（成功したジョブの記録が欠けています）'
          : result === 'skipped'
            ? undefined
            : '未実行、または診断データが欠けています',
    };
  }
  if (sha && record.sha && record.sha !== sha) {
    return {
      ...definition,
      status: 'stale',
      note: `別のコミット（${shortSha(record.sha)}）の記録のため採用しません`,
    };
  }
  if (result === 'success' && record.status !== 'success') {
    return {
      ...definition,
      status: 'stale',
      note: '前回の試行の記録が残っている可能性があるため採用しません',
    };
  }
  return { ...definition, status: record.status, record };
}

/**
 * ジョブごとの状態・ステップ・取得できなかった情報をまとめる。
 *
 * @param {object} options
 * @param {{ steps: Map<string, object>, coverage: object|null, problems: string[] }} options.data
 * @param {Record<string, { result?: string }>} options.needs `needs` コンテキスト
 * @param {string} options.sha 集約対象のコミット
 * @param {Record<string, { url?: string, stepNumber?: number }>} [options.jobLinks] ジョブ名ごとのログの場所
 * @returns {object[]} ジョブごとの集約
 */
export function resolveJobs({ data, needs, sha, jobLinks = {} }) {
  return jobDefinitions.map((definition) => {
    const reported = needs[definition.id]?.result;
    const result = jobResults.has(reported) ? reported : 'missing';
    const known = new Set(definition.steps.map((step) => step.id));
    // 診断を記録した実行ジョブ。結果は集約したジョブ（`definition.id`）から読むが、記録は実行ジョブ別に出る
    const recordJobs = definition.jobs ?? [definition.id];
    // 実行ジョブがジョブ名と異なる記録には、そのジョブのログの場所を付ける
    const withLogs = (step) => {
      const logs = step.record && step.record.job !== definition.id && jobLinks[step.record.job];
      return logs ? { ...step, logs } : step;
    };
    const steps = definition.steps.map((step) => {
      const record = recordJobs
        .map((recordJob) => data.steps.get(`${recordJob}/${step.id}`))
        .find(Boolean);
      return withLogs(resolveStep(step, record, { result, sha }));
    });
    for (const [key, record] of data.steps) {
      const [job, id] = key.split('/');
      if (recordJobs.includes(job) && !known.has(id)) {
        steps.push(
          withLogs(resolveStep({ id, title: record.name ?? id }, record, { result, sha })),
        );
      }
    }
    const issues = [];
    if (result === 'missing') issues.push('ジョブの結果を取得できませんでした');
    if (['failure', 'cancelled'].includes(result)) {
      const explained = steps.some((step) => ['failure', 'cancelled'].includes(step.status));
      if (!explained && definition.id !== 'react-doctor') {
        issues.push('失敗したステップの診断データがありません。ログを確認してください');
      }
    }
    const logs = jobLinks[definition.id];
    return {
      id: definition.id,
      title: definition.title,
      result,
      url: logs?.url,
      stepNumber: logs?.stepNumber,
      steps,
      issues,
      coverage: definition.coverage ? resolveCoverage(data.coverage, { result, sha }) : undefined,
    };
  });
}

/** カバレッジの記録を、コミットと突き合わせて採用するか決める */
function resolveCoverage(coverage, { result, sha }) {
  if (!coverage) {
    return {
      status: 'missing',
      note:
        result === 'success'
          ? 'カバレッジのデータが見つかりません'
          : 'カバレッジを計測できていません（テストの失敗などで未出力）',
    };
  }
  if (sha && coverage.sha && coverage.sha !== sha) {
    return { status: 'stale', note: '別のコミットの計測値のため採用しません' };
  }
  return { status: 'success', data: coverage };
}

/** 全体の状態。失敗・キャンセルを最優先し、次に取得漏れ（`incomplete`）を示す */
function overallStatus(jobs, problems) {
  if (jobs.some((job) => ['failure', 'cancelled'].includes(job.result))) return 'failure';
  const incomplete =
    problems.length > 0 ||
    jobs.some(
      (job) =>
        job.result !== 'success' ||
        job.steps.some((step) => ['missing', 'stale'].includes(step.status)) ||
        (job.coverage && job.coverage.status !== 'success'),
    );
  return incomplete ? 'incomplete' : 'success';
}

/** 表の「概要」欄に出す短い要約 */
function summarize(step) {
  const record = step.record;
  if (!record) return step.note ?? '-';
  const doctor = record.reactDoctor;
  if (doctor) {
    if (doctor.skipped) return 'React ファイルの変更なし（対象外）';
    if (doctor.error) return '診断を完了できませんでした';
    const parts = [];
    if (typeof doctor.score === 'number') parts.push(`スコア ${doctor.score}`);
    parts.push(`error ${doctor.errorCount} 件`, `warning ${doctor.warningCount} 件`);
    if (doctor.fixedCount > 0) parts.push(`解消 ${doctor.fixedCount} 件`);
    return parts.join(' · ');
  }
  if (record.status === 'success') {
    const counts = record.counts;
    return counts
      ? Object.entries(counts)
          .map(([name, count]) => `${name} ${count}`)
          .join(' · ')
      : '-';
  }
  const parts = [];
  if (record.diagnostics?.length) parts.push(`指摘 ${record.diagnostics.length} 件`);
  if (record.failedTests?.length) parts.push(`失敗テスト ${record.failedTests.length} 件`);
  if (parts.length === 0) parts.push(`終了コード ${record.exitCode}`);
  return parts.join(' · ');
}

/**
 * ステップのログ場所。失敗したステップが分かればそこへ、無ければジョブのページへ。
 * `job` にはジョブ、または実行ジョブのログを持つステップ（`step.logs`）を渡す
 */
function logLink(job, runUrl) {
  if (job.url) {
    const anchor = job.stepNumber ? `#step:${job.stepNumber}:1` : '';
    return link('ログ', `${job.url}${anchor}`);
  }
  return link('実行ログ', runUrl);
}

/** 内容の長い診断・失敗テストの表示件数。コメントは上限が厳しいため少なくする */
const limits = {
  comment: { diagnostics: 20, tests: 10, tail: 2500, message: 1200 },
  summary: { diagnostics: 100, tests: 50, tail: 12_000, message: 4000 },
};

/** 位置を `path:line:column` にする */
function location(item) {
  if (!item.file) return '-';
  const position = item.line ? `:${item.line}${item.column ? `:${item.column}` : ''}` : '';
  return `${item.file}${position}`;
}

/** 診断の表（ファイル・ルール・内容）。内容は先頭 1 行で、全文は出力の末尾に出る */
function diagnosticsTable(diagnostics, max) {
  const shown = diagnostics.slice(0, max);
  const rows = shown.map((item) => [
    item.severity === 'warning' ? '⚠️' : '❌',
    item.file ? cell(location(item)) : '-',
    item.rule ? cell(item.rule) : '-',
    cell(item.message.split('\n')[0].slice(0, 300)),
  ]);
  const lines = [table(['', '場所', 'ルール', '内容'], rows)];
  if (diagnostics.length > shown.length) {
    lines.push('', `他 ${diagnostics.length - shown.length} 件はログを参照してください。`);
  }
  return lines;
}

/** 失敗したテストの一覧（位置・名前・エラー原文） */
function failedTestLines(tests, { max, message }) {
  const lines = ['失敗したテスト:', ''];
  for (const test of tests.slice(0, max)) {
    const project = test.project ? ` [${test.project}]` : '';
    lines.push(`- ${inlineCode(location(test))}${project} ${inlineCode(test.name)}`);
    if (test.message) {
      lines.push('', codeBlock(truncateTail(test.message, message).text), '');
    }
  }
  if (tests.length > max) {
    lines.push('', `他 ${tests.length - max} 件はログを参照してください。`);
  }
  return lines;
}

/** React Doctor の指摘（修正方法つき） */
function reactDoctorLines(record, max) {
  const errors = record.diagnostics.filter((item) => item.severity === 'error');
  const warnings = record.diagnostics.filter((item) => item.severity !== 'error');
  const lines = [];
  if (record.reactDoctor.error) {
    lines.push(
      '診断を完了できませんでした。エラー原文:',
      '',
      codeBlock(record.reactDoctor.error),
      '',
    );
  }
  for (const [title, list] of [
    ['error（マージをブロック）', errors],
    ['warning', warnings],
  ]) {
    if (list.length === 0) continue;
    lines.push(`${title} ${list.length} 件:`, '', ...diagnosticsTable(list, max), '');
    const helps = [...new Set(list.map((item) => item.help).filter(Boolean))].slice(0, 5);
    if (helps.length > 0) {
      lines.push('修正の手がかり:', '', ...helps.map((help) => `- ${help.split('\n')[0]}`), '');
    }
  }
  if ((record.reactDoctor.incompleteChecks ?? []).length > 0) {
    lines.push(
      `実行できなかったチェック: ${record.reactDoctor.incompleteChecks.map(inlineCode).join('、')}`,
      '',
    );
  }
  return lines;
}

/** 失敗・キャンセル・取得漏れのあるステップの詳細ブロック */
function stepDetail(job, step, { runUrl, mode }) {
  const limit = limits[mode];
  const record = step.record;
  const logs = step.logs ?? job;
  const lines = [`#### ${statusLabel(step.status)} ${job.title} › ${step.title}`, ''];
  if (!record) {
    lines.push(
      step.note ?? '診断データがありません。',
      '',
      `${logLink(logs, runUrl)}を確認してください。`,
      '',
    );
    return lines;
  }
  lines.push(
    `再現コマンド: ${inlineCode(record.command)}${record.durationMs ? ` ・ 所要 ${formatDuration(record.durationMs)}` : ''} ・ ${logLink(logs, runUrl)}`,
    '',
  );
  if (record.reactDoctor) {
    lines.push(...reactDoctorLines(record, limit.diagnostics));
  } else {
    if (record.diagnostics.length > 0) {
      lines.push(...diagnosticsTable(record.diagnostics, limit.diagnostics), '');
    }
    if (record.failedTests.length > 0) {
      lines.push(
        ...failedTestLines(record.failedTests, { max: limit.tests, message: limit.message }),
        '',
      );
    }
  }
  if (record.outputTail && !record.reactDoctor) {
    const tail = truncateTail(record.outputTail, limit.tail);
    lines.push(
      '<details>',
      `<summary>エラー出力（末尾${tail.truncated || record.outputTruncated ? '・一部のみ' : ''}）</summary>`,
      '',
      codeBlock(tail.text),
      '',
      '</details>',
      '',
    );
  }
  return lines;
}

/**
 * 集約結果を Markdown にする。コメントと Summary で同じ構成を使い、表示件数の上限だけを変える。
 *
 * @param {object} report {@link buildCiReport} の結果の `data`
 * @param {'comment'|'summary'} mode
 * @returns {string}
 */
export function renderReport(report, mode) {
  const { runUrl } = report;
  const failed = report.jobs.filter((job) => ['failure', 'cancelled'].includes(job.result));
  const headline = {
    success: '✅ すべて成功',
    incomplete: '⚠️ 失敗はないが、一部の結果を取得できていない',
    failure: `❌ 失敗あり（${failed.length} ジョブ）`,
  }[report.status];
  const commit = report.repository
    ? link(shortSha(report.sha), `${report.serverUrl}/${report.repository}/commit/${report.sha}`)
    : shortSha(report.sha);
  const lines = [
    ...(mode === 'comment'
      ? [
          REPORT_MARKER,
          `<!-- fuyugyo-ci-report:meta ${JSON.stringify({ sha: report.sha, runId: report.runId, attempt: report.runAttempt })} -->`,
        ]
      : []),
    `## Quality Check の結果: ${headline}`,
    '',
    `計測コミット: ${commit} ・ ${link('実行ログ', runUrl)} ・ 試行 ${report.runAttempt}`,
    '',
  ];

  const rows = [];
  for (const job of report.jobs) {
    if (job.steps.length === 0) continue;
    for (const step of job.steps) {
      rows.push([
        job.title,
        step.title,
        statusLabel(step.status),
        escapeSummary(summarize(step)),
        step.record?.durationMs ? formatDuration(step.record.durationMs) : '-',
        ['failure', 'cancelled', 'missing', 'stale'].includes(step.status)
          ? logLink(step.logs ?? job, runUrl)
          : '-',
      ]);
    }
    if (job.result !== 'success' && job.steps.every((step) => step.status === 'skipped')) {
      rows.push([
        job.title,
        '（ジョブ全体）',
        statusLabel(job.result),
        '-',
        '-',
        logLink(job, runUrl),
      ]);
    }
  }
  lines.push(table(['チェック', 'ステップ', '状態', '概要', '所要', 'ログ'], rows), '');

  const details = [];
  for (const job of report.jobs) {
    for (const issue of job.issues) {
      details.push(`#### ⚠️ ${job.title}`, '', `${issue}（${logLink(job, runUrl)}）`, '');
    }
    for (const step of job.steps) {
      if (['failure', 'cancelled', 'missing', 'stale'].includes(step.status)) {
        // 成功したジョブの欠落は取得漏れとして、失敗の詳細と同じ形で示す
        details.push(...stepDetail(job, step, { runUrl, mode }));
      }
    }
  }
  const scan = report.jobs.find((job) => job.id === 'react-doctor')?.steps[0];
  // 成功していても警告があれば、React Doctor の指摘（warning）は参照できるようにする
  if (scan?.status === 'success' && scan.record?.diagnostics?.length > 0) {
    details.push(
      '<details>',
      `<summary>React Doctor の指摘（warning ${scan.record.diagnostics.length} 件）</summary>`,
      '',
      ...reactDoctorLines(scan.record, limits[mode].diagnostics),
      '</details>',
      '',
    );
  }
  if (details.length > 0) {
    lines.push('### 失敗・要確認の詳細', '', ...details);
  }

  const testJob = report.jobs.find((job) => job.coverage);
  if (testJob?.coverage?.data) {
    lines.push(...renderCoverageSection(testJob.coverage.data, '###'));
  } else if (testJob?.coverage) {
    lines.push('### テストカバレッジ', '', `⚠️ ${testJob.coverage.note}`, '');
  }

  if (report.problems.length > 0) {
    lines.push(
      '### 診断データの取得状況',
      '',
      ...report.problems.map((problem) => `- ⚠️ ${problem}`),
      '',
    );
  }
  lines.push(...footer(report));

  const markdown = lines.join('\n');
  const notice = `> ⚠️ 長すぎるため一部を省略しました。全文は ${link('実行ログ', runUrl)} と Actions Summary を参照してください。`;
  return fitMarkdown(markdown, mode === 'comment' ? COMMENT_LIMIT : SUMMARY_LIMIT, notice);
}

/** 表のセルに入れる要約から `|` を取り除く */
function escapeSummary(text) {
  return text.replace(/\|/g, '\\|');
}

function footer(report) {
  const notes = [];
  if (report.commentSkippedReason) notes.push(report.commentSkippedReason);
  return notes.length > 0 ? ['---', '', ...notes.map((note) => `_${note}_`), ''] : [];
}

/**
 * 集約結果（構造化データと Markdown）を組み立てる。
 *
 * @param {object} options
 * @param {{ steps: Map<string, object>, coverage: object|null, problems: string[] }} options.data {@link loadReportData} の結果
 * @param {Record<string, { result?: string }>} options.needs
 * @param {NodeJS.ProcessEnv} options.env GitHub Actions の環境変数
 * @param {Record<string, { url?: string, stepNumber?: number }>} [options.jobLinks]
 * @param {string} [options.commentSkippedReason] コメントを投稿しない理由（Summary に添える）
 * @returns {{ json: object, comment: string, summary: string }}
 */
export function buildCiReport({ data, needs, env, jobLinks, commentSkippedReason }) {
  const sha = env.CI_HEAD_SHA ?? env.GITHUB_SHA ?? '';
  const serverUrl = env.GITHUB_SERVER_URL ?? 'https://github.com';
  const repository = env.GITHUB_REPOSITORY ?? '';
  const runId = env.GITHUB_RUN_ID ?? '';
  const runAttempt = Number(env.GITHUB_RUN_ATTEMPT ?? 1);
  const jobs = resolveJobs({ data, needs, sha, jobLinks });
  const report = {
    schema: REPORT_SCHEMA,
    sha,
    repository,
    serverUrl,
    runId,
    runAttempt,
    runUrl: `${serverUrl}/${repository}/actions/runs/${runId}`,
    event: env.GITHUB_EVENT_NAME ?? '',
    prNumber: env.PR_NUMBER ? Number(env.PR_NUMBER) : null,
    problems: data.problems,
    commentSkippedReason,
    status: overallStatus(jobs, data.problems),
    jobs: jobs.map((job) => ({
      ...job,
      steps: job.steps.map(({ record, ...step }) => ({ ...step, ...(record ? { record } : {}) })),
    })),
  };
  return {
    json: report,
    comment: renderReport(report, 'comment'),
    summary: renderReport(report, 'summary'),
  };
}

/** gh CLI で GitHub API を呼ぶ */
function ghApi(path, method = 'GET', data) {
  const args = ['api', path, '--method', method];
  if (data !== undefined) args.push('--input', '-');
  const output = execFileSync('gh', args, {
    input: data === undefined ? undefined : JSON.stringify(data),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return output.trim() === '' ? undefined : JSON.parse(output);
}

/**
 * 実行中の Run の各ジョブについて、ログのページと失敗したステップの番号を取得する。
 * 取得できなくてもレポートは作れるため、失敗は空の結果にして警告だけ出す。
 *
 * @param {(path: string) => Promise<any>|any} api
 * @param {string} repository `owner/name`
 * @param {string} runId
 * @returns {Promise<Record<string, { url?: string, stepNumber?: number }>>}
 */
export async function fetchJobLinks(api, repository, runId) {
  try {
    // 一部のジョブだけ再実行した場合も、各ジョブの最新の試行を返す
    const response = await api(
      `repos/${repository}/actions/runs/${runId}/jobs?per_page=100&filter=latest`,
    );
    const links = {};
    for (const job of response?.jobs ?? []) {
      const failedStep = (job.steps ?? []).find((step) => step.conclusion === 'failure');
      links[job.name] = { url: job.html_url, stepNumber: failedStep?.number };
    }
    return links;
  } catch (error) {
    console.error(`::warning::ジョブのログ URL を取得できませんでした: ${error.message}`);
    return {};
  }
}

/** コメント本文の先頭付近に埋めたメタ情報を読む */
function readMeta(body) {
  const matched = /<!-- fuyugyo-ci-report:meta (\{.*?\}) -->/.exec(body ?? '');
  try {
    return matched ? JSON.parse(matched[1]) : undefined;
  } catch {
    return undefined;
  }
}

/** 既存コメントが、同じコミットでこの実行より新しい実行（または試行）のものか */
function isNewerRun(existing, meta) {
  if (existing?.sha !== meta.sha || !/^\d+$/.test(existing.runId) || !/^\d+$/.test(meta.runId)) {
    return false;
  }
  const existingId = BigInt(existing.runId);
  const currentId = BigInt(meta.runId);
  return existingId > currentId || (existingId === currentId && existing.attempt > meta.runAttempt);
}

/**
 * PR の sticky コメントを 1 件に保って作成・更新する。
 * 古い実行が新しい結果を上書きしないよう、PR の head が進んでいる場合と、
 * 同じコミットでより新しい実行の結果が既にある場合は更新しない。
 * 旧カバレッジコメントは見つけたら同じコメントを引き継ぎ、重複は削除して 1 件にする。
 *
 * @param {object} options
 * @param {(path: string, method?: string, data?: unknown) => Promise<any>} options.api
 * @param {string} options.repository `owner/name`
 * @param {number} options.prNumber
 * @param {string} options.body 先頭に {@link REPORT_MARKER} を持つコメント本文
 * @param {{ sha: string, runId: string, runAttempt: number }} options.meta
 * @returns {Promise<{ action: 'created'|'updated'|'skipped', reason?: string }>}
 */
export async function upsertComment({ api, repository, prNumber, body, meta }) {
  const repo = `repos/${repository}`;
  const pull = await api(`${repo}/pulls/${prNumber}`);
  if (pull.head.sha !== meta.sha) {
    return {
      action: 'skipped',
      reason: `PR の head が ${shortSha(pull.head.sha)} に進んでいるため、古い実行（${shortSha(meta.sha)}）の結果は投稿しません`,
    };
  }
  const comments = [];
  for (let page = 1; ; page += 1) {
    const items = await api(`${repo}/issues/${prNumber}/comments?per_page=100&page=${page}`);
    comments.push(...items);
    if (items.length < 100) break;
  }
  const markers = [REPORT_MARKER, ...LEGACY_MARKERS];
  const owned = comments.filter(
    (comment) =>
      comment.user?.login === 'github-actions[bot]' &&
      markers.some((marker) => comment.body?.startsWith(marker)),
  );
  // 新しい目印のコメントを優先して引き継ぎ、無ければ旧コメントを使う
  const target =
    [...owned].reverse().find((comment) => comment.body.startsWith(REPORT_MARKER)) ?? owned.at(-1);
  if (target) {
    if (isNewerRun(readMeta(target.body), meta)) {
      return { action: 'skipped', reason: '同じコミットでより新しい実行の結果が既にあります' };
    }
    await api(`${repo}/issues/comments/${target.id}`, 'PATCH', { body });
    for (const extra of owned.filter((comment) => comment.id !== target.id)) {
      try {
        await api(`${repo}/issues/comments/${extra.id}`, 'DELETE');
      } catch (error) {
        console.error(`::warning::重複したコメントを削除できませんでした: ${error.message}`);
      }
    }
    return { action: 'updated' };
  }
  await api(`${repo}/issues/${prNumber}/comments`, 'POST', { body });
  return { action: 'created' };
}

/**
 * React Doctor の JSON レポート（固定した公式 action が `$RUNNER_TEMP/react-doctor-report-<run_id>.json` に出力する）を、
 * ステップ記録の形式に変換する。診断は `projects[].diagnostics`（無ければ最上位の `diagnostics`）から読む。
 *
 * @param {object} report React Doctor の JSON レポート
 * @param {NodeJS.ProcessEnv} env
 * @returns {object} `fuyugyo-ci-step/v1` の記録
 */
export function buildReactDoctorRecord(report, env) {
  const summary = report.summary ?? {};
  const baseline = report.baseline;
  const projects = report.projects ?? [];
  const collected = [];
  for (const project of projects) {
    // 診断のパスはプロジェクト相対のため、リポジトリルートからの相対に付け替える
    const prefix =
      typeof report.directory === 'string' && typeof project.directory === 'string'
        ? relative(report.directory, project.directory).replaceAll('\\', '/')
        : '';
    for (const diagnostic of project.diagnostics ?? []) {
      collected.push({ ...diagnostic, prefix: prefix.startsWith('..') ? '' : prefix });
    }
  }
  const raw =
    collected.length > 0
      ? collected
      : (Array.isArray(report.diagnostics) ? report.diagnostics : []).map((item) => ({
          ...item,
          prefix: '',
        }));
  const diagnostics = raw.map((item) => {
    const rule =
      item.plugin && !String(item.rule).includes('/') ? `${item.plugin}/${item.rule}` : item.rule;
    return {
      file: [item.prefix, item.filePath].filter(Boolean).join('/'),
      ...(typeof item.line === 'number' && item.line > 0 ? { line: item.line } : {}),
      ...(typeof item.column === 'number' && item.column > 0 ? { column: item.column } : {}),
      rule,
      severity: item.severity === 'error' ? 'error' : 'warning',
      message: String(item.message ?? item.title ?? ''),
      ...(item.help ? { help: String(item.help) } : {}),
    };
  });
  const baselineMode = report.schemaVersion === 2 || Boolean(baseline);
  const totalIssues = baselineMode
    ? (baseline?.newCount ?? 0)
    : (summary.totalDiagnosticCount ?? 0);
  const skipped =
    report.ok === true &&
    Boolean(report.diff) &&
    (summary.totalDiagnosticCount ?? 0) === 0 &&
    projects.length > 0 &&
    projects.every((project) => project.scannedFileCount === 0);
  const incompleteChecks = [
    ...new Set(
      projects.flatMap((project) => [
        ...(project.skippedChecks ?? []),
        ...Object.keys(project.skippedCheckReasons ?? {}),
      ]),
    ),
  ];
  const errorCount = summary.errorCount ?? 0;
  return {
    schema: STEP_SCHEMA,
    job: 'react-doctor',
    id: 'scan',
    name: 'React Doctor',
    command: 'npx react-doctor@latest --verbose --scope changed',
    status: report.ok === false || errorCount > 0 ? 'failure' : 'success',
    exitCode: report.ok === false ? 1 : errorCount > 0 ? 1 : 0,
    durationMs: report.elapsedMilliseconds ?? 0,
    sha: env.CI_HEAD_SHA ?? env.GITHUB_SHA ?? '',
    runId: env.GITHUB_RUN_ID ?? '',
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT ?? 1),
    diagnostics,
    failedTests: [],
    reactDoctor: {
      score: typeof summary.score === 'number' ? summary.score : null,
      errorCount,
      warningCount: summary.warningCount ?? 0,
      totalIssues,
      fixedCount: baseline?.fixedCount ?? 0,
      affectedFiles: summary.affectedFileCount ?? 0,
      mode: report.mode ?? null,
      skipped,
      incompleteChecks,
      error:
        report.ok === false ? String(report.error?.message ?? '診断を完了できませんでした') : null,
    },
    outputTail: '',
    outputTruncated: false,
  };
}

/** `--name value` 形式の引数を読む */
function readOptions(args) {
  const options = new Map();
  for (let index = 0; index < args.length; index += 2) {
    options.set(args[index].replace(/^--/, ''), args[index + 1]);
  }
  return options;
}

/** `needs` の JSON を読む。壊れていれば空として扱い、結果は「取得できませんでした」になる */
function readNeeds(text) {
  try {
    return JSON.parse(text ?? '{}');
  } catch {
    return {};
  }
}

async function main(argv, env) {
  const [command, ...args] = argv;
  if (command === 'react-doctor') {
    // 診断レポートが無い・壊れている場合は記録を作らない（集約側が「データなし」として表示する）
    let report;
    try {
      report = JSON.parse(readFileSync(args[0], 'utf8'));
    } catch (error) {
      console.error(`::warning::React Doctor のレポートを読み込めませんでした: ${error.message}`);
      return;
    }
    const record = buildReactDoctorRecord(report, env);
    const dir = reportDir(env);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'react-doctor--scan.json'), `${JSON.stringify(record)}\n`);
    return;
  }
  const options = readOptions(args);
  if (command === 'build') {
    const out = options.get('out') ?? 'ci-report-out';
    const data = loadReportData(options.get('data') ?? 'ci-report-data');
    const isForkPull =
      env.GITHUB_EVENT_NAME === 'pull_request' && env.PR_HEAD_REPO !== env.GITHUB_REPOSITORY;
    const jobLinks = env.GH_TOKEN
      ? await fetchJobLinks(ghApi, env.GITHUB_REPOSITORY, env.GITHUB_RUN_ID)
      : {};
    const result = buildCiReport({
      data,
      needs: readNeeds(env.NEEDS_JSON),
      env,
      jobLinks,
      commentSkippedReason: isForkPull
        ? 'fork からの PR のため、PR コメントは投稿していません（この Summary が結果です）。'
        : undefined,
    });
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'ci-report.json'), `${JSON.stringify(result.json, null, 2)}\n`);
    writeFileSync(join(out, 'comment.md'), result.comment);
    writeFileSync(join(out, 'summary.md'), result.summary);
    return;
  }
  if (command === 'comment') {
    const out = options.get('out') ?? 'ci-report-out';
    try {
      const report = JSON.parse(readFileSync(join(out, 'ci-report.json'), 'utf8'));
      const outcome = await upsertComment({
        api: ghApi,
        repository: env.GITHUB_REPOSITORY,
        prNumber: Number(env.PR_NUMBER),
        body: readFileSync(join(out, 'comment.md'), 'utf8'),
        meta: { sha: report.sha, runId: report.runId, runAttempt: report.runAttempt },
      });
      console.log(
        outcome.action === 'skipped'
          ? `PR コメントは更新しませんでした: ${outcome.reason}`
          : `PR コメントを${outcome.action === 'created' ? '作成' : '更新'}しました`,
      );
    } catch (error) {
      // 投稿の失敗（権限・API 障害）で CI の結果を赤くしない。結果は Actions Summary に残る
      console.error(`::warning::PR コメントを投稿できませんでした: ${error.message}`);
    }
    return;
  }
  throw new Error('使い方: ci-report.mjs <react-doctor|build|comment> ...');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
  }
}
