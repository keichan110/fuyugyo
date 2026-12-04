import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

/** 実際の原稿から利用ガイドを生成し、成果物の整合（リンク・画像・ロール別の領域）を検証する */
const outRoot = mkdtempSync(join(tmpdir(), 'fuyugyo-manual-build-'));
execFileSync('node', ['scripts/manual/build.ts', outRoot], { stdio: 'pipe' });
test.after(() => rmSync(outRoot, { recursive: true, force: true }));

const read = (role) => readFileSync(join(outRoot, 'manual', role, 'index.html'), 'utf8');

/** 再帰的にファイルの相対パスを列挙する */
function files(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name), base)
      : [join(dir, entry.name).slice(base.length + 1)],
  );
}

for (const role of ['member', 'manager']) {
  test(`${role}: noindex と「アプリに戻る」があり、ページ内リンクと画像が有効`, () => {
    const html = read(role);
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.match(html, /<a href="\/">アプリに戻る<\/a>/);
    assert.match(html, /<nav id="toc"/);

    const ids = new Set([...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]));
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) {
      assert.ok(ids.has(id), `リンク先 #${id} がページ内にありません`);
    }
    const sources = [...html.matchAll(/<img src="([^"]+)"/g)].map((match) => match[1]);
    assert.ok(sources.length > 0);
    for (const src of sources) {
      assert.ok(src.startsWith(`/manual/${role}/images/`), `${src} がロールの領域外です`);
      assert.ok(existsSync(join(outRoot, src)), `${src} が生成されていません`);
    }
    // 配信する画像は使用画像だけ
    const generated = files(join(outRoot, 'manual', role, 'images')).map(
      (path) => `/manual/${role}/images/${path}`,
    );
    assert.deepEqual(generated.sort(), [...new Set(sources)].sort());
  });
}

test('メンバー向けにマネージャー向けの本文・画像への参照を含めず、マネージャー向けはメンバー向けの公開 URL を指す', () => {
  assert.ok(!read('member').includes('/manual/manager'));
  assert.match(read('manager'), /<a href="\/manual\/member\/">/);
});
