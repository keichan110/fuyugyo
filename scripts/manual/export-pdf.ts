import { mkdir, readFile, realpath } from 'node:fs/promises';
import { dirname, extname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

const role = process.argv[2];
if (process.argv.length !== 3 || (role !== 'member' && role !== 'manager')) {
  throw new Error('使い方: node scripts/manual/export-pdf.ts <member|manager>');
}

const root = await realpath(fileURLToPath(new URL('../../', import.meta.url)));
const source = resolve(root, 'docs/manual', role);
const sharedImage = resolve(root, 'scripts/line-rich-menu/assets/instructor.jpg');
const index = resolve(source, 'README.md');
const output = resolve(root, 'output/pdf', `fuyugyo-${role}-manual.pdf`);
const htmlEntities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => htmlEntities[character] ?? character);

if ((await realpath(index)) !== index) {
  throw new Error(`目次の参照先が不正です: ${index}`);
}
const contents = await readFile(index, 'utf8');
const chapters = [...contents.matchAll(/^\d+\. \[[^\]]+\]\(([a-z-]+)\.md\)$/gm)];
if (!chapters.length) {
  throw new Error('目次に章がありません');
}
const anchors = new Map([[index, 'contents']]);
for (const [, slug] of chapters) {
  const path = resolve(source, `${slug}.md`);
  if (anchors.has(path)) {
    throw new Error(`目次に重複があります: ${path}`);
  }
  if ((await realpath(path)) !== path) {
    throw new Error(`章の参照先が不正です: ${path}`);
  }
  anchors.set(path, slug);
}

/** 本文中の強調とリンクを変換し、別ロールの章がPDFに入らないようにする。 */
function inline(value: string, path: string): string {
  const tokens = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)]+)\)/g;
  let html = '';
  let offset = 0;
  for (const match of value.matchAll(tokens)) {
    html += escapeHtml(value.slice(offset, match.index ?? offset));
    const [token, bold, label = '', href = ''] = match;
    const matchStart = match.index ?? offset;
    if (bold) {
      html += `<strong>${escapeHtml(bold)}</strong>`;
    } else {
      const target = resolve(dirname(path), href);
      const anchor = anchors.get(target);
      if (anchor) {
        html += `<a href="#${anchor}">${escapeHtml(label)}</a>`;
      } else if (role === 'manager' && target === resolve(root, 'docs/manual/member/README.md')) {
        // MANAGER版では別冊名を案内し、ローカルファイルへのリンクを残さない。
        html += escapeHtml(label);
      } else {
        throw new Error(`PDFに含まれないリンクです: ${path} → ${href}`);
      }
    }
    offset = matchStart + token.length;
  }
  return html + escapeHtml(value.slice(offset));
}

/** 目次と各章で使用するMarkdownの見出し・段落・リスト・画像を印刷用HTMLにする。 */
async function render(markdown: string, path: string): Promise<string> {
  const html = [];
  let list: 'ol' | 'ul' | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    const item = /^(?:(\d+)\. |(-) )(.+)$/.exec(line);
    const nextList = item ? (item[1] ? 'ol' : 'ul') : undefined;
    if (list && list !== nextList) {
      html.push(`</${list}>`);
    }
    if (item && nextList) {
      if (list !== nextList) {
        html.push(`<${nextList}>`);
      }
      list = nextList;
      html.push(`<li>${inline(item[3] ?? '', path)}</li>`);
      continue;
    }
    list = undefined;
    if (!line.trim()) {
      continue;
    }

    const heading = /^(#{1,3}) (.+)$/.exec(line);
    const picture = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(line);
    if (heading) {
      const tag = `h${(heading[1] ?? '').length}`;
      html.push(`<${tag}>${inline(heading[2] ?? '', path)}</${tag}>`);
    } else if (picture) {
      const [, alt = '', href = ''] = picture;
      const image = await realpath(resolve(dirname(path), href));
      const within = relative(resolve(source, 'images'), image);
      if (image !== sharedImage && (within === '..' || within.startsWith(`..${sep}`))) {
        throw new Error(`PDFに含められない画像です: ${href}`);
      }
      const extension = extname(image);
      if (extension !== '.png' && extension !== '.jpg') {
        throw new Error(`未対応の画像です: ${image}`);
      }
      const data = await readFile(image, 'base64');
      const mime = extension === '.png' ? 'image/png' : 'image/jpeg';
      html.push(`<figure><img src="data:${mime};base64,${data}" alt="${escapeHtml(alt)}"></figure>`);
    } else {
      html.push(`<p>${inline(line, path)}</p>`);
    }
  }
  if (list) {
    html.push(`</${list}>`);
  }
  return html.join('\n');
}

const sections = [`<section id="contents">${await render(contents, index)}</section>`];
for (const [path, anchor] of anchors) {
  if (path === index) {
    continue;
  }
  sections.push(`<section id="${anchor}">${await render(await readFile(path, 'utf8'), path)}</section>`);
}

const title = (contents.split('\n')[0] ?? '').replace(/^# /, '');
const html = `<!doctype html><html lang="ja"><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
  body { margin: 0; font: 11pt/1.65 "Hiragino Sans", "Noto Sans CJK JP", sans-serif; color: #172b34; }
  section + section { break-before: page; }
  h1, h2, h3 { line-height: 1.35; break-after: avoid; }
  h1 { font-size: 23pt; margin: 0 0 14pt; border-bottom: 2px solid #22636c; padding-bottom: 8pt; }
  h2 { font-size: 15pt; margin: 16pt 0 6pt; }
  h3 { font-size: 12pt; margin: 13pt 0 5pt; }
  p, ol, ul { margin: 0 0 8pt; }
  li { margin: 0 0 4pt; }
  a { color: #17616f; text-underline-offset: 2pt; }
  figure { break-inside: avoid; margin: 10pt 0 13pt; }
  img { display: block; break-inside: avoid; margin-inline: auto; max-width: 100%; max-height: 104mm; border: 1px solid #d7dfe1; }
  #contents ol { margin-top: 18pt; }
</style><body>${sections.join('\n')}</body></html>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  const invalidImage = await page.locator('img').evaluateAll((images) =>
    images.some((image) => !image.complete || image.naturalWidth === 0),
  );
  if (invalidImage) {
    throw new Error('画像を読み込めませんでした');
  }
  await mkdir(dirname(output), { recursive: true });
  await page.pdf({
    path: output,
    format: 'A4',
    margin: { top: '15mm', right: '16mm', bottom: '16mm', left: '16mm' },
    printBackground: true,
    displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate: '<div style="width:100%;text-align:center;font:9px sans-serif;color:#566970"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    outline: true,
    tagged: true,
  });
  console.log(output);
} finally {
  await browser.close();
}
