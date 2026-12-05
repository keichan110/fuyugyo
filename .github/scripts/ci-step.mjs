import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { parseOutput } from './ci-diagnostics.mjs';
import { stripAnsi, tailLines, truncateTail } from './report-markdown.mjs';

/** ステップ記録の形式名。集約側（ci-report.mjs）が読み取るときに照合する */
export const STEP_SCHEMA = 'fuyugyo-ci-step/v1';

/** 記録に残す出力末尾の行数・文字数。コメントの上限に収めるため、さらに集約側で切り詰める */
const OUTPUT_TAIL_LINES = 150;
const OUTPUT_TAIL_CHARS = 12_000;

/** メモリに保持する出力の上限。超えた分は古い側から捨てる（解析は末尾側に出る要約を優先する） */
const OUTPUT_CAPTURE_LIMIT = 16 * 1024 * 1024;

/**
 * コマンドを実行して出力を素通しで流しつつ、標準出力と標準エラーを時系列に連結して返す。
 * 終了コードは変更せずそのまま返す（呼び出し側が同じコードで終了することで、合否判定を変えない）。
 *
 * @param {object} options
 * @param {string} options.command
 * @param {string[]} options.args
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {string} [options.cwd]
 * @param {NodeJS.WritableStream} [options.stdout] 素通しの出力先
 * @param {NodeJS.WritableStream} [options.stderr]
 * @param {NodeJS.Process} [options.parent] シグナルを受け取る親プロセス
 * @returns {Promise<{ exitCode: number, cancelled: boolean, output: string, durationMs: number }>}
 */
export function runCommand({
  command,
  args,
  env = process.env,
  cwd = process.cwd(),
  stdout = process.stdout,
  stderr = process.stderr,
  parent = process,
}) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const chunks = [];
    let captured = 0;
    let cancelled = false;
    const capture = (sink) => (chunk) => {
      sink.write(chunk);
      chunks.push(chunk);
      captured += chunk.length;
      while (captured > OUTPUT_CAPTURE_LIMIT && chunks.length > 1) {
        captured -= chunks.shift().length;
      }
    };

    const child = spawn(command, args, { env, cwd, stdio: ['inherit', 'pipe', 'pipe'] });
    child.stdout.on('data', capture(stdout));
    child.stderr.on('data', capture(stderr));

    // ジョブのキャンセルは SIGTERM / SIGINT で届く。子へ転送し、キャンセルとして記録する
    const forward = (signal) => {
      cancelled = true;
      child.kill(signal);
    };
    const onTerm = () => forward('SIGTERM');
    const onInt = () => forward('SIGINT');
    parent.on('SIGTERM', onTerm);
    parent.on('SIGINT', onInt);

    const finish = (exitCode) => {
      parent.off('SIGTERM', onTerm);
      parent.off('SIGINT', onInt);
      resolve({
        exitCode,
        cancelled,
        output: Buffer.concat(chunks).toString('utf8'),
        durationMs: Date.now() - startedAt,
      });
    };
    child.on('error', (error) => {
      // 起動できなかった（コマンドが見つからない等）場合も失敗として扱い、原因を出力に残す
      const message = `${command}: ${error.message}\n`;
      stderr.write(message);
      chunks.push(Buffer.from(message));
      finish(127);
    });
    child.on('close', (code, signal) => {
      finish(code ?? (signal === 'SIGINT' ? 130 : 143));
    });
  });
}

/**
 * ステップの実行結果から、集約用の記録を組み立てる。
 *
 * @param {object} options
 * @param {string} options.id ステップの識別子（集約側の期待リストと対応する）
 * @param {string} options.name 表示名
 * @param {string} options.parser {@link parseOutput} の種類
 * @param {string[]} options.commandLine 実行したコマンドと引数（再現コマンドとして記録する）
 * @param {{ exitCode: number, cancelled: boolean, output: string, durationMs: number }} options.result
 * @param {NodeJS.ProcessEnv} options.env
 * @param {string} [options.root]
 * @returns {object} `fuyugyo-ci-step/v1` の記録
 */
export function buildStepRecord({ id, name, parser, commandLine, result, env, root }) {
  const parsed = parseOutput(parser, result.output, root);
  const tail = truncateTail(
    tailLines(stripAnsi(result.output), OUTPUT_TAIL_LINES),
    OUTPUT_TAIL_CHARS,
  );
  let status = 'success';
  if (result.exitCode !== 0) status = result.cancelled ? 'cancelled' : 'failure';
  return {
    schema: STEP_SCHEMA,
    job: env.GITHUB_JOB ?? '',
    id,
    name,
    command: commandLine.join(' '),
    status,
    exitCode: result.exitCode,
    durationMs: result.durationMs,
    // PR ではマージ結果ではなく利用者が識別できる head のコミットを記録し、古い実行のデータを見分ける
    sha: env.CI_HEAD_SHA ?? env.GITHUB_SHA ?? '',
    runId: env.GITHUB_RUN_ID ?? '',
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT ?? 1),
    diagnostics: parsed.diagnostics,
    failedTests: parsed.failedTests,
    ...(parsed.counts ? { counts: parsed.counts } : {}),
    outputTail: tail.text,
    outputTruncated: tail.truncated,
  };
}

/**
 * コマンドライン引数を読む。`--id <id> [--name <表示名>] [--parser <種類>] -- <コマンド...>` の形式。
 *
 * @param {string[]} argv
 * @returns {{ id: string, name: string, parser: string, commandLine: string[] }}
 */
export function parseArgs(argv) {
  const separator = argv.indexOf('--');
  if (separator < 0 || separator === argv.length - 1) {
    throw new Error('`--` の後に実行するコマンドを指定してください');
  }
  const options = new Map();
  const head = argv.slice(0, separator);
  for (let index = 0; index < head.length; index += 2) {
    const key = head[index];
    const value = head[index + 1];
    if (!key.startsWith('--') || value === undefined) {
      throw new Error(`引数を解釈できません: ${key}`);
    }
    options.set(key.slice(2), value);
  }
  const id = options.get('id');
  if (!id || !/^[a-z0-9-]+$/.test(id)) {
    throw new Error('--id には英小文字・数字・ハイフンの識別子を指定してください');
  }
  return {
    id,
    name: options.get('name') ?? id,
    parser: options.get('parser') ?? 'none',
    commandLine: argv.slice(separator + 1),
  };
}

/** 記録の出力先ディレクトリ。ワークスペースの外に置き、後続の lint・format の対象にならないようにする */
export function reportDir(env) {
  return env.CI_REPORT_DIR ?? join(env.RUNNER_TEMP ?? tmpdir(), 'ci-report');
}

/**
 * 指定コマンドを実行し、結果を記録して、コマンドの終了コードをそのまま返す。
 * 記録の書き込みに失敗してもコマンドの合否は変えない（警告だけ出す）。
 *
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<number>} コマンドの終了コード
 */
export async function runStep(argv, env = process.env) {
  const { id, name, parser, commandLine } = parseArgs(argv);
  const [command, ...args] = commandLine;
  const result = await runCommand({ command, args, env });
  try {
    const record = buildStepRecord({
      id,
      name,
      parser,
      commandLine,
      result,
      env,
      root: process.cwd(),
    });
    const dir = reportDir(env);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${record.job || 'job'}--${id}.json`), `${JSON.stringify(record)}\n`);
  } catch (error) {
    console.error(`::warning::CI レポート用の記録を保存できませんでした: ${error.message}`);
  }
  return result.exitCode;
}

// CLI: node .github/scripts/ci-step.mjs --id lint --name ESLint --parser eslint -- pnpm run lint
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await runStep(process.argv.slice(2));
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 2;
  }
}
