import assert from 'node:assert/strict';
import test from 'node:test';

import {
  cell,
  codeBlock,
  fitMarkdown,
  formatDuration,
  inlineCode,
  link,
  statusLabel,
  stripAnsi,
  table,
  tailLines,
  truncateTail,
} from './report-markdown.mjs';

test('状態は日本語のラベルにし、未知の状態は成功に見せない', () => {
  assert.equal(statusLabel('success'), '✅ 成功');
  assert.equal(statusLabel('failure'), '❌ 失敗');
  assert.equal(statusLabel('skipped'), '⏭️ スキップ');
  assert.equal(statusLabel('cancelled'), '🚫 キャンセル');
  assert.equal(statusLabel('なにか'), '⚠️ データなし');
});

test('コードブロックは内容のバッククォート列より長い区切りを使う', () => {
  assert.equal(codeBlock('a\nb'), '```\na\nb\n```');
  assert.equal(codeBlock('x ``` y'), '````\nx ``` y\n````');
  // 内容にある区切りでブロックから抜け出せず、メンションも展開されない位置に収まる
  const block = codeBlock('```\n@someone');
  assert.ok(block.startsWith('````\n') && block.endsWith('\n````'));
});

test('インラインコードはバッククォートと改行に負けない', () => {
  assert.equal(inlineCode('a`b'), '``a`b``');
  assert.equal(inlineCode('`x`'), '`` `x` ``');
  assert.equal(inlineCode('a\nb'), '`a b`');
});

test('表のセルは列を壊す | と改行を逃がす', () => {
  assert.equal(cell('a|b'), '`a\\|b`');
  assert.equal(
    table(['A', 'B'], [['1', '2']], ['left', 'right']),
    '| A | B |\n| --- | ---: |\n| 1 | 2 |',
  );
});

test('リンクのラベルは角括弧を逃がし、URL が無ければラベルだけ返す', () => {
  assert.equal(link('a[b]', 'https://example.com'), '[a\\[b\\]](https://example.com)');
  assert.equal(link('x', undefined), 'x');
});

test('ANSI・末尾・所要時間の整形', () => {
  assert.equal(stripAnsi('\u001b[31mred\u001b[0m'), 'red');
  assert.equal(tailLines('1\n2\n3\n4', 2), '3\n4');
  assert.deepEqual(truncateTail('abcdef', 3), { text: 'def', truncated: true });
  assert.deepEqual(truncateTail('abc', 3), { text: 'abc', truncated: false });
  assert.equal(formatDuration(5000), '5秒');
  assert.equal(formatDuration(83_000), '1分23秒');
  assert.equal(formatDuration(undefined), '-');
});

test('上限を超えたら行の境界で切り、開いたコードブロックと折りたたみを閉じて案内を付ける', () => {
  const body = [
    '<details>',
    '',
    '```',
    ...Array.from({ length: 200 }, (_, i) => `line ${i}`),
    '```',
    '</details>',
  ].join('\n');
  const fitted = fitMarkdown(body, 400, '> 省略しました');
  assert.ok(fitted.length <= 400, `長さ ${fitted.length}`);
  assert.ok(fitted.endsWith('> 省略しました'));
  assert.equal((fitted.match(/^```$/gm) ?? []).length % 2, 0);
  assert.equal(
    (fitted.match(/<details>/g) ?? []).length,
    (fitted.match(/<\/details>/g) ?? []).length,
  );
  // 上限以下なら変更しない
  assert.equal(fitMarkdown('short', 400, 'x'), 'short');
});
