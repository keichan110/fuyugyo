import { isAbsolute, relative } from 'node:path';

import { stripAnsi } from './report-markdown.mjs';

/**
 * CI の各コマンドの出力から、ファイル・行・ルール・失敗テストを可能な範囲で取り出す。
 * 出力形式はツールの標準（非 TTY）に依存する最善努力の解析で、読み取れなかった分は
 * 呼び出し側が出力の末尾（エラー原文）を載せて補う。解析結果が空でも失敗の判定には影響しない。
 *
 * @typedef {object} Diagnostic
 * @property {string} [file] リポジトリ相対のパス
 * @property {number} [line]
 * @property {number} [column]
 * @property {string} [rule] ルール名・エラーコード
 * @property {'error'|'warning'} severity
 * @property {string} message エラー原文（複数行可）
 *
 * @typedef {object} FailedTest
 * @property {string} name テスト名（describe を含む）
 * @property {string} [file]
 * @property {number} [line]
 * @property {string} [project] Playwright の project 名
 * @property {string} [message]
 *
 * @typedef {object} ParsedOutput
 * @property {Diagnostic[]} diagnostics
 * @property {FailedTest[]} failedTests
 * @property {Record<string, number>} [counts] テスト件数（passed / failed / skipped / flaky）
 */

/** 1 件の message に残す最大行数。原文が長大でもコメントを埋めないための上限 */
const MESSAGE_LINE_LIMIT = 12;

/** 絶対パスをリポジトリ相対にする（リポジトリ外はそのまま） */
function toRelative(path, root) {
  if (!root || !isAbsolute(path)) return path.replace(/^\.\//, '');
  const rel = relative(root, path);
  return rel.startsWith('..') ? path : rel;
}

/** `tsc` の `path(line,col): error TSxxxx: message` 形式 */
function parseTsc(lines, root) {
  const diagnostics = [];
  for (const line of lines) {
    const matched = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/.exec(line);
    if (matched) {
      diagnostics.push({
        file: toRelative(matched[1], root),
        line: Number(matched[2]),
        column: Number(matched[3]),
        rule: matched[5],
        severity: matched[4],
        message: matched[6],
      });
    } else if (/^\s+\S/.test(line) && diagnostics.length > 0) {
      // 型エラーの詳細は字下げされた継続行として続く
      const last = diagnostics.at(-1);
      if (last.message.split('\n').length < MESSAGE_LINE_LIMIT) {
        last.message += `\n${line.trim()}`;
      }
    }
  }
  return { diagnostics, failedTests: [] };
}

/** ESLint の stylish 形式（ファイル見出し行 + 字下げされた `line:col  level  message  rule`） */
function parseEslint(lines, root) {
  const diagnostics = [];
  let file;
  for (const line of lines) {
    const problem = /^\s+(\d+):(\d+)\s+(error|warning)\s+(.*?)(?:\s{2,}([@\w/.-]+))?$/.exec(line);
    if (problem && file) {
      diagnostics.push({
        file: toRelative(file, root),
        line: Number(problem[1]),
        column: Number(problem[2]),
        rule: problem[5],
        severity: problem[3],
        message: problem[4].trim(),
      });
    } else if (/^\S+\.(?:[cm]?[jt]sx?|json|css)$/.test(line)) {
      file = line;
    }
  }
  return { diagnostics, failedTests: [] };
}

/** `prettier --check` の `[warn] path` 行（整形が必要なファイル） */
function parsePrettier(lines) {
  const diagnostics = [];
  for (const line of lines) {
    const matched = /^\[warn\] (\S.*)$/.exec(line);
    if (matched && !/^Code style issues/.test(matched[1])) {
      diagnostics.push({
        file: matched[1],
        rule: 'prettier',
        severity: 'error',
        message: 'Prettier の整形と差分があります（pnpm exec prettier --write で修正）',
      });
    }
  }
  return { diagnostics, failedTests: [] };
}

/** Vitest の失敗（` FAIL  file > describe > name`）と、カバレッジ閾値の未達 */
function parseVitest(lines, root) {
  const failedTests = [];
  const diagnostics = [];
  const seen = new Set();
  for (let index = 0; index < lines.length; index += 1) {
    const threshold =
      /^ERROR: Coverage for (\w+) \(([\d.]+)%\) does not meet (?:global )?threshold \(([\d.]+)%\)(?: for (.*))?$/.exec(
        lines[index],
      );
    if (threshold) {
      diagnostics.push({
        rule: 'coverage-threshold',
        severity: 'error',
        message: lines[index].replace(/^ERROR: /, ''),
      });
      continue;
    }
    const failed = /^\s*FAIL\s+(?:\[[^\]]+\]\s+)?(\S+?)(?: > (.+))?$/.exec(lines[index]);
    if (!failed || !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(failed[1])) continue;
    const file = toRelative(failed[1], root);
    const name = failed[2] ?? '(ファイル全体)';
    const key = `${file}\0${name}`;
    if (seen.has(key)) continue;
    seen.add(key);

    // 次の FAIL までを、この失敗の本文として読む
    const body = [];
    for (let next = index + 1; next < lines.length && !/^\s*FAIL\s/.test(lines[next]); next += 1) {
      body.push(lines[next]);
    }
    const message = body
      .filter((line) => line.trim() !== '' && !/^[⎯-]+/.test(line.trim()))
      .slice(0, MESSAGE_LINE_LIMIT)
      .map((line) => line.trimEnd())
      .join('\n');
    // スタック上の ` ❯ file:line:col` のうち、失敗したテストファイル自身の行を位置にする
    const escaped = failed[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const position = body
      .map((line) => new RegExp(`${escaped}:(\\d+):\\d+`).exec(line))
      .find(Boolean);
    failedTests.push({
      name,
      file,
      ...(position ? { line: Number(position[1]) } : {}),
      message: message.trim(),
    });
  }
  return { diagnostics, failedTests };
}

/** `node --test` の spec 形式（`test at file:line:col` の直後に `✖ name`） */
function parseNodeTest(lines, root) {
  const failedTests = [];
  for (let index = 0; index < lines.length; index += 1) {
    const at = /^test at (.+?):(\d+):\d+$/.exec(lines[index]);
    const failed = at && /^✖ (.+?) \([\d.]+ms\)$/.exec(lines[index + 1] ?? '');
    if (!failed) continue;
    const body = [];
    // 字下げされた本文を読む。`at ...` で始まるスタックトレース以降は原因の把握に不要なため含めない
    for (let next = index + 2; next < lines.length && /^\s/.test(lines[next]); next += 1) {
      if (/^\s+at\s/.test(lines[next])) break;
      body.push(lines[next].trim());
    }
    failedTests.push({
      name: failed[1],
      file: toRelative(at[1].replace(/^file:\/\//, ''), root),
      line: Number(at[2]),
      message: body.slice(0, MESSAGE_LINE_LIMIT).join('\n'),
    });
  }
  return { diagnostics: [], failedTests };
}

/** Playwright list reporter の失敗見出し（`1) [project] › file:line:col › title`）と件数行 */
function parsePlaywright(lines, root) {
  const failedTests = [];
  const counts = {};
  for (let index = 0; index < lines.length; index += 1) {
    const header = /^\s*\d+\) (?:\[(.+?)\] › )?(.+?):(\d+):\d+ › (.+)$/.exec(lines[index]);
    if (header) {
      const body = [];
      for (
        let next = index + 1;
        next < lines.length && !/^\s*\d+\) /.test(lines[next]) && body.length < 40;
        next += 1
      ) {
        if (lines[next].trim() !== '') body.push(lines[next].trim());
      }
      failedTests.push({
        // 見出しの末尾には罫線（`──────`）が付く
        name: header[4].replace(/\s*─+$/, ''),
        file: toRelative(header[2], root),
        line: Number(header[3]),
        ...(header[1] ? { project: header[1] } : {}),
        message: body.slice(0, MESSAGE_LINE_LIMIT).join('\n'),
      });
      continue;
    }
    const count = /^\s+(\d+) (passed|failed|skipped|flaky|did not run)\b/.exec(lines[index]);
    if (count) {
      counts[count[2] === 'did not run' ? 'notRun' : count[2]] = Number(count[1]);
    }
  }
  return {
    diagnostics: [],
    failedTests,
    ...(Object.keys(counts).length > 0 ? { counts } : {}),
  };
}

const parsers = {
  tsc: parseTsc,
  eslint: parseEslint,
  prettier: parsePrettier,
  playwright: parsePlaywright,
  // test:coverage は Node テストの後に Vitest を実行するため、両方の形式を読む
  tests: (lines, root) => {
    const node = parseNodeTest(lines, root);
    const vitest = parseVitest(lines, root);
    return {
      diagnostics: vitest.diagnostics,
      failedTests: [...node.failedTests, ...vitest.failedTests],
    };
  },
  none: () => ({ diagnostics: [], failedTests: [] }),
};

/** 解析器の種類 */
export const parserNames = Object.keys(parsers);

/**
 * コマンドの出力を、指定した形式で解析する。未知の形式は解析なしとして扱う。
 *
 * @param {string} parser {@link parserNames} のいずれか
 * @param {string} output 標準出力と標準エラーを時系列に連結した出力
 * @param {string} [root] 絶対パスを相対化する基準ディレクトリ
 * @returns {ParsedOutput}
 */
export function parseOutput(parser, output, root) {
  const lines = stripAnsi(output).split(/\r?\n/);
  return (parsers[parser] ?? parsers.none)(lines, root);
}
