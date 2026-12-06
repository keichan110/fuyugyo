// Node 環境に置かれたテストのうち、サーバーで動くコードを「直接」読み込むものを検出する。
// 直接とは、テスト本体と test/ 配下ヘルパー経由で読み込む src モジュールを指す。
// 画面専用モジュールが内部でサーバー到達モジュール（両側で使う schema.ts など）を読み込むのは
// 本番でもブラウザで動くため、そこから先は辿らない。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import ts from 'typescript';

/** import 指定子に補完する拡張子・index の候補 */
const RESOLVE_SUFFIXES = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];

/**
 * ソースから値として読み込まれるモジュール指定子を列挙する。
 * `import type` / `export type` と、全指定子が type-only のものは除く。動的 import() は値として扱う。
 *
 * @param {string} source TypeScript のソースコード
 * @param {string} fileName 解析に使うファイル名（拡張子で TSX かどうかを判定する）
 * @returns {string[]} 値 import のモジュール指定子
 */
export function listValueImportSpecifiers(source, fileName) {
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const specifiers = [];

  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      // 副作用 import（clause なし）は値として扱う
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            bindings !== undefined &&
            ts.isNamedImports(bindings) &&
            bindings.elements.length > 0 &&
            bindings.elements.every((element) => element.isTypeOnly)));
      if (!typeOnly) {
        specifiers.push(node.moduleSpecifier.text);
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const exportClause = node.exportClause;
      const typeOnly =
        node.isTypeOnly ||
        (exportClause !== undefined &&
          ts.isNamedExports(exportClause) &&
          exportClause.elements.length > 0 &&
          exportClause.elements.every((element) => element.isTypeOnly));
      if (!typeOnly) {
        specifiers.push(node.moduleSpecifier.text);
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return specifiers;
}

/**
 * import 指定子をファイルの絶対パスへ解決する。`@/` は src、相対パスは importer 基準。
 * パッケージ・解決できないものは null を返す。
 *
 * @param {string} specifier import 指定子
 * @param {string} importer import 元ファイルの絶対パス
 * @param {string} srcDir src ディレクトリの絶対パス
 * @returns {string | null} 解決した絶対パス
 */
export function resolveSpecifier(specifier, importer, srcDir) {
  let base;
  if (specifier.startsWith('@/')) {
    base = join(srcDir, specifier.slice(2));
  } else if (specifier.startsWith('.')) {
    base = resolve(dirname(importer), specifier);
  } else {
    return null;
  }
  for (const suffix of RESOLVE_SUFFIXES) {
    const candidate = base + suffix;
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

/**
 * ファイルが値として直接読み込む、解決済みモジュールの絶対パスを返す。
 *
 * @param {string} file 対象ファイルの絶対パス
 * @param {string} srcDir src ディレクトリの絶対パス
 * @returns {string[]} 解決できたモジュールの絶対パス
 */
function listResolvedImports(file, srcDir) {
  const specifiers = listValueImportSpecifiers(readFileSync(file, 'utf8'), file);
  return specifiers
    .map((specifier) => resolveSpecifier(specifier, file, srcDir))
    .filter((resolved) => resolved !== null);
}

/** @param {string} file @param {string} dir */
const isInside = (file, dir) => file.startsWith(dir + '/');

/**
 * サーバーの入口から値 import をたどって到達できる src のモジュール集合を求める。
 *
 * @param {string} entryFile サーバー入口の絶対パス
 * @param {string} srcDir src ディレクトリの絶対パス
 * @returns {Set<string>} 到達できるモジュールの絶対パス
 */
export function collectServerReachable(entryFile, srcDir) {
  const reached = new Set([entryFile]);
  const queue = [entryFile];
  while (queue.length > 0) {
    const current = queue.pop();
    for (const next of listResolvedImports(current, srcDir)) {
      if (isInside(next, srcDir) && !reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
    }
  }
  return reached;
}

/**
 * テストが直接読み込む src モジュールを求める。test/ 配下のヘルパーは経由して辿り、src に入った時点で止める。
 *
 * @param {string} testFile テストファイルの絶対パス
 * @param {string} srcDir src ディレクトリの絶対パス
 * @param {string} testDir test ディレクトリの絶対パス
 * @returns {Set<string>} 直接読み込む src モジュールの絶対パス
 */
export function collectDirectSrcImports(testFile, srcDir, testDir) {
  const seen = new Set([testFile]);
  const direct = new Set();
  const queue = [testFile];
  while (queue.length > 0) {
    const current = queue.pop();
    for (const next of listResolvedImports(current, srcDir)) {
      if (isInside(next, srcDir)) {
        direct.add(next);
      } else if (isInside(next, testDir) && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return direct;
}

/** @param {string} dir */
function listTestFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return listTestFiles(path);
    }
    // vitest の node プロジェクトは *.{test,spec}.ts を拾うため、両方を対象にする
    return /\.(test|spec)\.ts$/.test(entry.name) ? [path] : [];
  });
}

/**
 * Workers 環境で動かすべきなのに Node 環境側に置かれているテストの違反を検出する。
 *
 * @param {{ root: string }} options リポジトリ（またはフィクスチャ）のルート
 * @returns {{ testFile: string, modules: string[] }[]} 違反（ルート相対パス）
 */
export function findPlacementViolations({ root }) {
  const srcDir = join(root, 'src');
  const testDir = join(root, 'test');
  const reachable = collectServerReachable(join(srcDir, 'index.ts'), srcDir);
  const violations = [];
  for (const testFile of listTestFiles(testDir)) {
    if (testFile.endsWith('.integration.test.ts') || testFile.endsWith('.workers.test.ts')) {
      continue;
    }
    const modules = [...collectDirectSrcImports(testFile, srcDir, testDir)]
      .filter((module) => reachable.has(module))
      .map((module) => module.slice(root.length + 1));
    if (modules.length > 0) {
      violations.push({ testFile: testFile.slice(root.length + 1), modules: modules.sort() });
    }
  }
  // ディレクトリ走査順に依存しないよう、ファイル名で並べて出力を安定させる
  return violations.sort((a, b) => a.testFile.localeCompare(b.testFile));
}
