/**
 * 利用ガイドの Markdown を、ロールごとの HTML ページと使用画像として書き出す。
 * `vite build` の後に実行し、既定ではビルド成果物の `dist/client/manual` に生成する。
 * 使い方: node scripts/manual/build.ts [出力先のルート（既定: dist/client）]
 */
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import { renderManualPage, type ManualRole, type ManualSource } from './render.ts';

const ROLES: readonly ManualRole[] = ['member', 'manager'];

/** 1ロール分の原稿（README と各章）を読み込む */
async function readSource(role: ManualRole): Promise<ManualSource> {
  const dir = join('docs/manual', role);
  const chapters: Record<string, string> = {};
  for (const name of await readdir(dir)) {
    if (!name.endsWith('.md') || name === 'README.md') continue;
    chapters[name.slice(0, -'.md'.length)] = await readFile(join(dir, name), 'utf8');
  }
  return { role, readme: await readFile(join(dir, 'README.md'), 'utf8'), chapters };
}

const outRoot = resolve(process.argv[2] ?? 'dist/client');
// 古い生成物が残らないよう、毎回作り直す
await rm(join(outRoot, 'manual'), { recursive: true, force: true });

for (const role of ROLES) {
  const page = renderManualPage(await readSource(role));
  const pageDir = join(outRoot, 'manual', role);
  await mkdir(pageDir, { recursive: true });
  await writeFile(join(pageDir, 'index.html'), page.html);
  for (const image of page.images) {
    const target = join(outRoot, image.publicPath);
    await mkdir(dirname(target), { recursive: true });
    // 存在しない画像はここで失敗し、リンク切れのままリリースされない
    await cp(image.sourcePath, target);
  }
  console.log(`manual/${role}: ページ 1・画像 ${page.images.length} 件を生成しました`);
}
