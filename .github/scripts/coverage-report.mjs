import { readFileSync } from 'node:fs';
import { matchesGlob, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** PR コメントを探し当てて上書きするための目印。レポートの先頭行に置く */
export const COVERAGE_REPORT_MARKER = '<!-- fuyugyo-coverage-report -->';

/** 構造化データの形式名 */
export const COVERAGE_DATA_SCHEMA = 'fuyugyo-coverage/v1';

const metrics = ['lines', 'statements', 'functions', 'branches'];

/** 未カバー分岐の多いファイルとして表に載せる上限件数 */
export const UNCOVERED_BRANCH_FILE_LIMIT = 10;

/** 閾値判定と表示を揃えるため、istanbul-lib-coverage と同じ式で小数第2位まで切り捨てる（総数 0 は 100%） */
function percent({ covered, total }) {
  return total > 0 ? Math.floor((1000 * 100 * covered) / total / 10) / 100 : 100;
}

function formatCell(pct, threshold) {
  if (threshold === undefined) {
    return `${pct}%`;
  }
  return `${pct >= threshold ? '✅' : '❌'} ${pct}%（≥ ${threshold}）`;
}

function formatRow(label, fileCount, pcts, thresholds = {}) {
  const cells = metrics.map((metric) => formatCell(pcts[metric], thresholds[metric]));
  return `| ${label} | ${fileCount} | ${cells.join(' | ')} |`;
}

/**
 * 未カバー分岐の多いファイルを上位から選ぶ。未カバー数の降順で、同数はパスの昇順に並べる。
 * 未カバー分岐のないファイルは載せない。
 *
 * @param {{ path: string, coverage: Record<string, { covered: number, total: number }> }[]} files
 * @returns {{ path: string, uncovered: number, total: number, pct: number }[]} 最大 {@link UNCOVERED_BRANCH_FILE_LIMIT} 件
 */
export function topUncoveredBranchFiles(files) {
  return files
    .map(({ path, coverage }) => ({
      path,
      uncovered: coverage.branches.total - coverage.branches.covered,
      total: coverage.branches.total,
      pct: percent(coverage.branches),
    }))
    .filter((file) => file.uncovered > 0)
    .sort((a, b) => b.uncovered - a.uncovered || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .slice(0, UNCOVERED_BRANCH_FILE_LIMIT);
}

/** 未カバー分岐の上位ファイルを Markdown の節にする */
function formatUncoveredBranchSection(top, headingLevel) {
  return [
    `${headingLevel}# 未カバー分岐が多いファイル（上位 ${UNCOVERED_BRANCH_FILE_LIMIT} 件）`,
    '',
    ...(top.length === 0
      ? ['未カバーの分岐を持つファイルはありません。']
      : [
          '| ファイル | 未カバー | 総数 | Branches |',
          '| --- | ---: | ---: | ---: |',
          ...top.map(
            (file) => `| \`${file.path}\` | ${file.uncovered} | ${file.total} | ${file.pct}% |`,
          ),
        ]),
    '',
    'この表は分岐数の多さだけで並べたもので、UI と業務リスクの優先順位は別物。テストを足す順序は業務上の重大性で決める。',
    '',
  ];
}

/**
 * Vitest の json-summary と coverage.thresholds から、全体と glob ごとのカバー率を構造化データにする。
 * glob ごとの値は Vitest の閾値判定と同じく、該当ファイルのカバー数・総数を合算して求める。
 * PR コメント・Actions Summary の Markdown と、再利用できる JSON の両方がこのデータから作られる。
 *
 * @param {object} options
 * @param {Record<string, Record<string, { covered: number, total: number, pct: number }>>} options.summary
 *   `coverage-summary.json` の内容（キーは `total` と各ファイルの絶対パス）
 * @param {Record<string, unknown>} options.thresholds `vitest.config.ts` の `coverage.thresholds`
 * @param {string} options.root ファイルパスを glob と照合するための基準ディレクトリ
 * @param {string} [options.sha] 計測したコミット
 * @returns {{
 *   schema: string,
 *   sha?: string,
 *   rows: { label: string, glob?: string, fileCount: number, pcts: Record<string, number>, thresholds: Record<string, number> }[],
 *   uncoveredBranchFiles: { path: string, uncovered: number, total: number, pct: number }[],
 * }}
 */
export function buildCoverageData({ summary, thresholds, root, sha }) {
  const files = Object.entries(summary)
    .filter(([path]) => path !== 'total')
    .map(([path, coverage]) => ({ path: relative(root, path), coverage }));

  const rows = [
    {
      label: 'src 全体',
      fileCount: files.length,
      pcts: Object.fromEntries(metrics.map((metric) => [metric, summary.total[metric].pct])),
      thresholds: numericThresholds(thresholds),
    },
  ];
  // 指標名・perFile などのキーを除き、値がオブジェクトのものを glob ごとの閾値として扱う
  for (const [glob, globThresholds] of Object.entries(thresholds)) {
    if (metrics.includes(glob) || typeof globThresholds !== 'object' || globThresholds === null) {
      continue;
    }
    const matched = files.filter((file) => matchesGlob(file.path, glob));
    const pcts = Object.fromEntries(
      metrics.map((metric) => [
        metric,
        percent({
          covered: matched.reduce((sum, file) => sum + file.coverage[metric].covered, 0),
          total: matched.reduce((sum, file) => sum + file.coverage[metric].total, 0),
        }),
      ]),
    );
    rows.push({
      label: `\`${glob}\``,
      glob,
      fileCount: matched.length,
      pcts,
      thresholds: numericThresholds(globThresholds),
    });
  }

  return {
    schema: COVERAGE_DATA_SCHEMA,
    ...(sha ? { sha } : {}),
    rows,
    uncoveredBranchFiles: topUncoveredBranchFiles(files),
  };
}

/** 閾値の設定から、4 指標の数値だけを取り出す */
function numericThresholds(thresholds) {
  return Object.fromEntries(
    metrics
      .filter((metric) => typeof thresholds[metric] === 'number')
      .map((metric) => [metric, thresholds[metric]]),
  );
}

/**
 * カバレッジのデータを、見出しから始まる Markdown の節にする（目印は含めない）。
 * PR コメントでは他のチェック結果と同じ階層に並べるため、見出しの階層を選べる。
 *
 * @param {ReturnType<typeof buildCoverageData>} data
 * @param {string} [headingLevel] 節見出しの記号（既定は `##`）
 * @returns {string[]} 行の配列
 */
export function renderCoverageSection(data, headingLevel = '##') {
  return [
    `${headingLevel} テストカバレッジ`,
    '',
    ...(data.sha ? [`計測コミット: \`${data.sha.slice(0, 7)}\``, ''] : []),
    '| 対象 | ファイル数 | Lines | Statements | Functions | Branches |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    ...data.rows.map((row) => formatRow(row.label, row.fileCount, row.pcts, row.thresholds)),
    '',
    '閾値は `vitest.config.ts` の `coverage.thresholds`。UI 層は E2E が主体のため全体値にのみ含める。',
    '',
    ...formatUncoveredBranchSection(data.uncoveredBranchFiles, headingLevel),
  ];
}

/**
 * Vitest の json-summary と coverage.thresholds から、カバー率の Markdown を組み立てる。
 *
 * @param {Parameters<typeof buildCoverageData>[0]} options {@link buildCoverageData} と同じ
 * @returns {string} 先頭に {@link COVERAGE_REPORT_MARKER} を置いた Markdown
 */
export function buildCoverageReport(options) {
  return [COVERAGE_REPORT_MARKER, ...renderCoverageSection(buildCoverageData(options))].join('\n');
}

// CLI: node .github/scripts/coverage-report.mjs <coverage-summary.json> [--json]（リポジトリ直下で実行）
// --json は構造化データ（CI レポートの集約用）、省略時は PR コメント用の Markdown を標準出力へ出す
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const summaryPath = args.find((arg) => !arg.startsWith('--'));
  if (!summaryPath) {
    throw new Error('coverage-summary.json のパスを指定してください');
  }
  const { default: config } = await import(pathToFileURL(resolve('vitest.config.ts')).href);
  const options = {
    summary: JSON.parse(readFileSync(summaryPath, 'utf8')),
    thresholds: config.test?.coverage?.thresholds ?? {},
    root: process.cwd(),
    sha: process.env.COVERAGE_SHA,
  };
  process.stdout.write(
    args.includes('--json')
      ? `${JSON.stringify(buildCoverageData(options))}\n`
      : buildCoverageReport(options),
  );
}
