import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { fetchJobLinks } from './ci-report.mjs';
import { reportDir, STEP_SCHEMA } from './ci-step.mjs';
import {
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
 * Release ワークフローの Actions Summary を生成する。
 * 承認の前に E2E の結果を、終了時に各工程（D1・Worker デプロイ・ヘルスチェック・公開）の個別状態と
 * リリースタグ・SHA を示す。本番の認証情報を扱うジョブの出力は載せず、状態（結果）だけを使う。
 */

/** 運用手順書（ロールバック・D1 復元の手順） */
const RUNBOOK_PATH = 'docs/settings/database-migration-deployment.md';

const SUMMARY_LIMIT = 900_000;

/** リリース候補の情報（`prepare` ジョブの出力）を表にする */
function candidateTable(candidate, { repository, serverUrl }) {
  const commit = candidate.sha
    ? link(
        inlineCode(shortSha(candidate.sha)),
        `${serverUrl}/${repository}/commit/${candidate.sha}`,
      )
    : '-';
  const tag = candidate.tag
    ? candidate.url
      ? link(candidate.tag, candidate.url)
      : candidate.tag
    : '-';
  return table(
    ['項目', '内容'],
    [
      ['タグ', tag],
      ['コミット（SHA）', candidate.sha ? `${commit}（\`${candidate.sha}\`）` : '-'],
      [
        'リリース',
        candidate.draft === 'true'
          ? 'ドラフト（公開前）'
          : candidate.tag
            ? '公開済みの再デプロイ'
            : '-',
      ],
    ],
  );
}

/** 環境変数からリリース候補の情報を読む */
function candidateFromEnv(env) {
  return {
    tag: env.RELEASE_TAG ?? '',
    sha: env.RELEASE_SHA ?? '',
    url: env.RELEASE_URL ?? '',
    draft: env.RELEASE_DRAFT ?? '',
  };
}

/** GitHub Actions の実行 URL */
function runUrlOf(env) {
  const serverUrl = env.GITHUB_SERVER_URL ?? 'https://github.com';
  return `${serverUrl}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
}

/**
 * 承認前の E2E 結果の Summary。記録（`ci-step.mjs` の出力）が無ければ「実行されていない」と示す。
 *
 * @param {object} options
 * @param {object|undefined} options.record `release-e2e` ステップの記録
 * @param {NodeJS.ProcessEnv} options.env
 * @returns {string}
 */
export function buildE2eSummary({ record, env }) {
  const repository = env.GITHUB_REPOSITORY ?? '';
  const serverUrl = env.GITHUB_SERVER_URL ?? 'https://github.com';
  const runUrl = runUrlOf(env);
  const candidate = candidateFromEnv(env);
  const status = record?.status ?? 'missing';
  const project = env.E2E_PROJECT === '*' ? undefined : env.E2E_PROJECT;
  const target = project ? `（${project}）` : '';
  const lines = [
    `## リリース E2E の結果${target}（承認前）: ${statusLabel(status)}`,
    '',
    candidateTable(candidate, { repository, serverUrl }),
    '',
  ];
  if (!record) {
    lines.push(
      'E2E の結果を記録できていません。E2E が実行されなかった（セットアップの失敗など）か、記録の保存に失敗しました。',
      '',
      `${link('実行ログ', runUrl)}を確認してください。本番へのデプロイは開始されません。`,
      '',
    );
    return lines.join('\n');
  }
  const counts = Object.entries(record.counts ?? {})
    .map(([name, count]) => `${name} ${count}`)
    .join(' · ');
  lines.push(
    table(
      ['項目', '内容'],
      [
        ['件数', counts || '-'],
        ['所要', formatDuration(record.durationMs)],
        ['コマンド', inlineCode(record.command)],
        ['ログ', link('実行ログ', runUrl)],
      ],
    ),
    '',
  );
  if (record.status === 'success') {
    lines.push(
      project
        ? 'このブラウザの全件 E2E が成功しました。全ブラウザの検証が成功すると `production` の承認に進みます。'
        : '全件 E2E が成功しました。`production` の承認を待っています。承認後に、D1 マイグレーション → Worker デプロイ → ヘルスチェック → リリース公開の順に進みます。',
      '',
    );
    return lines.join('\n');
  }
  lines.push(
    record.status === 'cancelled'
      ? 'E2E がキャンセルされたため、本番へのデプロイは開始しません。'
      : 'E2E が失敗したため、本番へのデプロイは開始しません（本番は変更されていません）。',
    '',
  );
  if (record.failedTests.length > 0) {
    lines.push('### 失敗したテスト', '');
    for (const test of record.failedTests.slice(0, 50)) {
      const project = test.project ? ` [${test.project}]` : '';
      const position = test.file ? `${test.file}${test.line ? `:${test.line}` : ''}` : '';
      lines.push(`- ${inlineCode(position)}${project} ${inlineCode(test.name)}`);
      if (test.message) {
        lines.push('', codeBlock(truncateTail(test.message, 4000).text), '');
      }
    }
    lines.push('');
  }
  if (record.outputTail) {
    const tail = truncateTail(record.outputTail, 12_000);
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
  return fitMarkdown(
    lines.join('\n'),
    SUMMARY_LIMIT,
    '> ⚠️ 長すぎるため一部を省略しました。全文は実行ログを参照してください。',
  );
}

/** ジョブの結果を、状態表示用のキーにそろえる */
function normalize(result) {
  return ['success', 'failure', 'cancelled', 'skipped'].includes(result) ? result : 'missing';
}

/**
 * デプロイ工程の個別状態から、本番の現在の状態を日本語の一文で説明する。
 * D1 の変更は自動では巻き戻らないため、DB と Worker の組み合わせを分けて示す。
 */
function productionState({ migrate, deploy, deployJob }) {
  if (deployJob === 'skipped' || deployJob === 'missing') {
    return '本番への操作は行っていません（本番は変更されていません）。';
  }
  if (deploy === 'success') {
    return migrate === 'success'
      ? 'D1 マイグレーションを適用し、Worker をデプロイ済みです。'
      : 'Worker をデプロイ済みです。';
  }
  if (migrate === 'success') {
    return 'D1 マイグレーションは適用済みですが、Worker のデプロイは完了していません（旧 Worker が新スキーマのまま稼働している状態です）。';
  }
  if (migrate === 'failure') {
    return 'D1 マイグレーションが失敗しました。失敗した migration は Wrangler がロールバックしますが、適用済みの migration は残ります。Worker はデプロイされていません。';
  }
  if (migrate === 'cancelled' || deploy === 'cancelled' || deploy === 'failure') {
    return 'デプロイ処理が中断または失敗しました。D1 と Worker のどこまで反映されたかをログで確認してください。';
  }
  return 'デプロイ前の確認で停止したため、本番は変更されていません。';
}

/** 状態ごとの補足（次に取るべき行動） */
function followUps({ needs, deploySteps, candidate }) {
  const result = (name) => normalize(needs[name]?.result);
  const notes = [];
  if (result('deploy') === 'failure' || result('deploy') === 'cancelled') {
    notes.push('`deploy` を再実行する前に、D1 と Worker の状態を確認してください。');
  }
  if (result('health-check') === 'failure') {
    notes.push(
      'Worker はデプロイ済みですがヘルスチェックに失敗しました。リリースは公開されていません。ロールバックの要否を判断してください。',
    );
  }
  if (result('release') === 'failure' || result('release') === 'cancelled') {
    notes.push(
      '公開に失敗しました。デプロイは完了しているため、`release` ジョブだけを再実行できます。',
    );
  }
  if (deploySteps.migrate === 'failure' || deploySteps.deploy === 'failure') {
    notes.push(`ロールバックと D1 Time Travel の手順は \`${RUNBOOK_PATH}\` を参照してください。`);
  }
  if (
    candidate.draft === 'true' &&
    result('release') === 'skipped' &&
    result('prepare') === 'success'
  ) {
    notes.push('リリースはドラフトのままです。');
  }
  return notes;
}

/**
 * 終了時の Summary。各工程の個別状態と、リリースタグ・SHA を示す。
 *
 * @param {object} options
 * @param {Record<string, { result?: string, outputs?: Record<string, string> }>} options.needs `needs` コンテキスト
 * @param {NodeJS.ProcessEnv} options.env
 * @param {Record<string, { url?: string, stepNumber?: number }>} [options.jobLinks]
 * @returns {string}
 */
export function buildFinalSummary({ needs, env, jobLinks = {} }) {
  const repository = env.GITHUB_REPOSITORY ?? '';
  const serverUrl = env.GITHUB_SERVER_URL ?? 'https://github.com';
  const runUrl = runUrlOf(env);
  const candidate = candidateFromEnv(env);
  const result = (name) => normalize(needs[name]?.result);
  const stepOutcome = (key) => normalize(needs.deploy?.outputs?.[key]);
  const deploySteps = {
    verify: stepOutcome('verify'),
    credentials: stepOutcome('credentials'),
    secrets: stepOutcome('secrets'),
    migrate: stepOutcome('migrate'),
    deploy: stepOutcome('deploy'),
  };
  const logs = (job, status) => {
    if (status === 'success' || status === 'skipped') return '-';
    if (job === 'e2e') {
      const browsers = Object.keys(jobLinks).filter((name) => /^e2e \(.+\)$/.test(name));
      if (browsers.length > 0) {
        return browsers.map((name) => logs(name, status)).join(' · ');
      }
    }
    const entry = jobLinks[job];
    const anchor = entry?.stepNumber ? `#step:${entry.stepNumber}:1` : '';
    const label = job.startsWith('e2e (') ? job : 'ログ';
    return entry?.url ? link(label, `${entry.url}${anchor}`) : link('実行ログ', runUrl);
  };
  const deployJob = result('deploy');
  const notStarted =
    deployJob === 'skipped' ? '未開始（ビルドまたは E2E が成功していないため）' : '';
  // 承認前に失敗した候補は deploy が始まらず、各ステップの出力も存在しない
  const stepStatus = (status) =>
    deployJob === 'skipped' || deployJob === 'missing' ? 'skipped' : status;
  const preflight = ['verify', 'credentials', 'secrets']
    .map((key) => deploySteps[key])
    .find((status) => status !== 'success');
  // 公開は `draft` が true のときだけ実行される。それ以外は公開済みの再デプロイで、対象外
  const publishApplicable = candidate.draft === 'true';

  const rows = [
    [
      '候補の準備',
      statusLabel(result('prepare')),
      'ドラフトの作成・リリースノート生成',
      logs('prepare', result('prepare')),
    ],
    [
      'ビルド',
      statusLabel(result('build')),
      '成果物の作成・ソースマップ公開の防止',
      logs('build', result('build')),
    ],
    [
      'E2E（全件）',
      statusLabel(result('e2e')),
      'デプロイ前のリリースゲート',
      logs('e2e', result('e2e')),
    ],
    [
      'デプロイ前の確認',
      statusLabel(stepStatus(preflight ?? 'success')),
      notStarted || '承認済み候補の検証・認証情報・Worker secret',
      logs('deploy', stepStatus(preflight ?? 'success')),
    ],
    [
      'D1 マイグレーション',
      statusLabel(stepStatus(deploySteps.migrate)),
      notStarted || '`wrangler d1 migrations apply --remote`',
      logs('deploy', stepStatus(deploySteps.migrate)),
    ],
    [
      'Worker デプロイ',
      statusLabel(stepStatus(deploySteps.deploy)),
      notStarted || '`wrangler deploy`',
      logs('deploy', stepStatus(deploySteps.deploy)),
    ],
    [
      'ヘルスチェック',
      statusLabel(result('health-check')),
      '`/api/health` が 200 を返すこと',
      logs('health-check', result('health-check')),
    ],
    [
      'リリース公開',
      publishApplicable ? statusLabel(result('release')) : '➖ 対象外',
      publishApplicable
        ? 'ドラフトの公開（最新リリースに設定）'
        : '公開済みリリースの再デプロイのため公開しません',
      publishApplicable ? logs('release', result('release')) : '-',
    ],
  ];

  const failed = [
    'prepare',
    'build',
    'e2e',
    'deploy',
    'health-check',
    ...(publishApplicable ? ['release'] : []),
  ].some((name) => ['failure', 'cancelled'].includes(result(name)));
  const incomplete = [
    'prepare',
    'build',
    'e2e',
    'deploy',
    'health-check',
    ...(publishApplicable ? ['release'] : []),
  ].some((name) => result(name) !== 'success');
  const headline = failed
    ? '❌ リリースは完了していません'
    : incomplete
      ? '⚠️ リリースは完了していません（未実行の工程があります）'
      : '✅ リリースが完了しました';

  const lines = [
    `## リリース結果: ${headline}`,
    '',
    candidateTable(candidate, { repository, serverUrl }),
    '',
    `本番の状態: ${productionState({ migrate: deploySteps.migrate, deploy: deploySteps.deploy, deployJob })}`,
    '',
    '### 工程ごとの状態',
    '',
    table(['工程', '状態', '内容', 'ログ'], rows),
    '',
  ];
  const notes = followUps({ needs, deploySteps, candidate });
  if (notes.length > 0) {
    lines.push('### 次に確認すること', '', ...notes.map((note) => `- ${note}`), '');
  }
  lines.push(
    `実行: ${link(`#${env.GITHUB_RUN_ID}`, runUrl)}（試行 ${env.GITHUB_RUN_ATTEMPT ?? 1}）`,
    '',
  );
  return lines.join('\n');
}

/** `needs` の JSON を読む。壊れていれば空として扱い、各工程は「データなし」になる */
function readNeeds(text) {
  try {
    return JSON.parse(text ?? '{}');
  } catch {
    return {};
  }
}

/** E2E のステップ記録を読む。無い・壊れている・別形式なら undefined */
function readE2eRecord(env) {
  try {
    const record = JSON.parse(readFileSync(join(reportDir(env), 'e2e--release-e2e.json'), 'utf8'));
    return record?.schema === STEP_SCHEMA ? record : undefined;
  } catch {
    return undefined;
  }
}

/** gh CLI で GitHub API を呼ぶ（ジョブのログ URL の取得にだけ使う） */
async function ghApi(path) {
  const { execFileSync } = await import('node:child_process');
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8' }));
}

// CLI: node .github/scripts/release-summary.mjs <e2e|final>（Markdown を標準出力へ出す）
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const command = process.argv[2];
    if (command === 'e2e') {
      process.stdout.write(
        buildE2eSummary({ record: readE2eRecord(process.env), env: process.env }),
      );
    } else if (command === 'final') {
      const jobLinks = process.env.GH_TOKEN
        ? await fetchJobLinks(ghApi, process.env.GITHUB_REPOSITORY, process.env.GITHUB_RUN_ID)
        : {};
      process.stdout.write(
        buildFinalSummary({ needs: readNeeds(process.env.NEEDS_JSON), env: process.env, jobLinks }),
      );
    } else {
      throw new Error('使い方: release-summary.mjs <e2e|final>');
    }
  } catch (error) {
    // Summary の生成失敗でリリースの結果を赤くしない。警告だけ出して終了する
    console.error(`::warning::リリースの Summary を生成できませんでした: ${error.message}`);
  }
}
