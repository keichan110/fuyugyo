import { posix } from 'node:path';

import MarkdownIt, { type Token } from 'markdown-it';

/** 利用ガイドの対象ロール。ロールごとに1ページを生成する */
export type ManualRole = 'member' | 'manager';

/** 1ロール分の Markdown 原稿 */
export type ManualSource = {
  role: ManualRole;
  /** 目次になる README.md の本文 */
  readme: string;
  /** 章の本文。キーは拡張子を除いたファイル名（章 ID） */
  chapters: Readonly<Record<string, string>>;
};

/** ページに含める画像。`sourcePath` はリポジトリ上のファイル、`publicPath` は配信 URL のパス */
export type ManualImage = { sourcePath: string; publicPath: string };

/** 生成したページと、そのページが参照する画像 */
export type ManualPage = { html: string; images: ManualImage[] };

/** 利用ガイドの公開 URL のパス。メンバー向けは未ログインで開ける */
export const MANUAL_BASE_PATHS = {
  member: '/manual/member/',
  manager: '/manual/manager/',
} as const satisfies Record<ManualRole, string>;

/**
 * 原稿の外にある画像のうち、配信に含めてよいもの。
 * キーは章からの相対パス。ロールごとに許可する画像だけを列挙し、管理用の画像を公開側に混ぜない。
 */
const EXTERNAL_IMAGES: Record<ManualRole, Readonly<Record<string, ManualImage>>> = {
  member: {
    '../../../scripts/line-rich-menu/assets/instructor.jpg': {
      sourcePath: 'scripts/line-rich-menu/assets/instructor.jpg',
      publicPath: `${MANUAL_BASE_PATHS.member}images/getting-started/rich-menu.jpg`,
    },
  },
  manager: {},
};

const CHAPTER_LINK = /^([a-z0-9-]+)\.md$/;
const TOC_ID = 'toc';

/** 章の見出し階層を1段下げる。ページ全体の h1 はガイドの題名だけにする */
function demoteHeading(token: Token): void {
  if (token.type === 'heading_open' || token.type === 'heading_close') {
    token.tag = `h${Math.min(Number(token.tag.slice(1)) + 1, 6)}`;
  }
}

/** トークンの属性値を文字列で返す。無い場合は空文字 */
function attribute(token: Token, name: string): string {
  const value = token.attrGet(name);
  return typeof value === 'string' ? value : '';
}

/** 本文中のリンクと画像（インライントークンの子要素）を取り出す */
function inlineChildren(tokens: Token[]): Token[] {
  return tokens.flatMap((token) => token.children ?? []);
}

/**
 * 利用ガイドを1ページの HTML に変換する。
 * 目次と章間リンクはページ内リンクへ、メンバー向けへのリンクは公開 URL に変換する。
 * 生 HTML は無効のままで、リンクの許可判定は markdown-it 標準（`validateLink`）に従う。
 * 章内の参照先や画像が存在しない・許可されていない場合は、原因を示して例外を投げる。
 *
 * @param source - 1ロール分の原稿
 * @returns ページ HTML と、使用する画像の一覧
 */
export function renderManualPage(source: ManualSource): ManualPage {
  const md = new MarkdownIt({ html: false });
  const images = new Map<string, ManualImage>();
  const defaultTableOpen = md.renderer.rules.table_open;
  // 表が画面幅を超えるスマートフォンでも、表だけを横にスクロールさせる
  md.renderer.rules.table_open = (tokens, idx, options, env, self) =>
    `<div class="table-wrap">${defaultTableOpen ? defaultTableOpen(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options)}`;
  const defaultTableClose = md.renderer.rules.table_close;
  md.renderer.rules.table_close = (tokens, idx, options, env, self) =>
    `${defaultTableClose ? defaultTableClose(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options)}</div>`;

  const readmeTokens = md.parse(source.readme, {});
  const order = chapterOrder(source, readmeTokens);

  /** リンクと画像を、配信先の URL に書き換えつつ検証する */
  const rewrite = (tokens: Token[], where: string): void => {
    for (const token of inlineChildren(tokens)) {
      if (token.type === 'link_open') {
        const href = attribute(token, 'href');
        token.attrSet('href', resolveLink(source, order, href, where));
      } else if (token.type === 'image') {
        const src = attribute(token, 'src');
        const image = resolveImage(source, src, where);
        images.set(image.publicPath, image);
        token.attrSet('src', image.publicPath);
        token.attrSet('loading', 'lazy');
      }
    }
  };

  rewrite(readmeTokens, 'README.md');
  const title = headingText(readmeTokens);
  const listStart = readmeTokens.findIndex((token) => token.type === 'ordered_list_open');
  const listEnd = readmeTokens.findIndex((token) => token.type === 'ordered_list_close');
  const render = (tokens: Token[]) => md.renderer.render(tokens, md.options, {});
  const head = render(readmeTokens.slice(0, listStart));
  const toc = render(readmeTokens.slice(listStart, listEnd + 1));
  const tail = render(readmeTokens.slice(listEnd + 1));

  const sections = order.map((slug) => {
    const tokens = md.parse(source.chapters[slug] ?? '', {});
    rewrite(tokens, `${slug}.md`);
    tokens.forEach(demoteHeading);
    return `<section id="${slug}">\n${render(tokens)}</section>`;
  });

  const body = [
    head,
    `<nav id="${TOC_ID}" aria-label="目次">\n<h2>目次</h2>\n${toc}</nav>`,
    tail,
    ...sections,
  ].join('\n');
  return { html: pageTemplate(md.utils.escapeHtml(title), body), images: [...images.values()] };
}

/** README の目次リンクから章の掲載順を取り、原稿と過不足がないことを確認する */
function chapterOrder(source: ManualSource, tokens: Token[]): string[] {
  const start = tokens.findIndex((token) => token.type === 'ordered_list_open');
  const end = tokens.findIndex((token) => token.type === 'ordered_list_close');
  if (start < 0 || end < start) {
    throw new Error(`${source.role}/README.md に章の目次（番号付きリスト）がありません`);
  }
  const order: string[] = [];
  for (const token of inlineChildren(tokens.slice(start, end))) {
    if (token.type !== 'link_open') continue;
    const slug = CHAPTER_LINK.exec(attribute(token, 'href'))?.[1];
    if (!slug || !(slug in source.chapters)) {
      throw new Error(`${source.role}/README.md の目次に、存在しない章への参照があります`);
    }
    order.push(slug);
  }
  const unlisted = Object.keys(source.chapters).filter((slug) => !order.includes(slug));
  if (unlisted.length > 0) {
    throw new Error(
      `${source.role}/README.md の目次に載っていない章があります: ${unlisted.join(', ')}`,
    );
  }
  return order;
}

/** 最初の見出し（ガイドの題名）の文字列を返す */
function headingText(tokens: Token[]): string {
  const index = tokens.findIndex((token) => token.type === 'heading_open');
  const text = tokens[index + 1]?.content;
  if (!text) throw new Error('README.md の先頭に題名の見出しがありません');
  return text;
}

/** 原稿内のリンクを配信先に書き換える。許可されていない参照は例外にする */
function resolveLink(
  source: ManualSource,
  order: readonly string[],
  href: string,
  where: string,
): string {
  if (href === 'README.md') return `#${TOC_ID}`;
  const slug = CHAPTER_LINK.exec(href)?.[1];
  if (slug && order.includes(slug)) return `#${slug}`;
  // マネージャー向けからメンバー向けへは、別ページの公開 URL で案内する
  if (source.role === 'manager' && href === '../member/README.md') return MANUAL_BASE_PATHS.member;
  if (href.startsWith('https://')) return href;
  throw new Error(`${source.role}/${where} のリンク「${href}」の参照先が解決できません`);
}

/** 原稿内の画像パスを、配信する画像へ対応付ける。ロールの領域外は許可リストにあるものだけ通す */
function resolveImage(source: ManualSource, src: string, where: string): ManualImage {
  const external = EXTERNAL_IMAGES[source.role][src];
  if (external) return external;
  const normalized = posix.normalize(src);
  if (!/^images\/[\w-]+\/[\w.-]+$/.test(normalized) || normalized !== src) {
    throw new Error(`${source.role}/${where} の画像「${src}」は配信対象として許可されていません`);
  }
  return {
    sourcePath: `docs/manual/${source.role}/${normalized}`,
    publicPath: `/manual/${source.role}/${normalized}`,
  };
}

/** 本文を包む HTML ページ。外部の読み込みを持たず、スマートフォンの幅に収まる */
function pageTemplate(title: string, body: string): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>
:root{color-scheme:light dark;--fg:#1f2328;--muted:#59636e;--bg:#fff;--line:#d1d9e0;--link:#0a5ec2}
@media (prefers-color-scheme:dark){:root{--fg:#e6edf3;--muted:#9198a1;--bg:#0d1117;--line:#3d444d;--link:#79b8ff}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.8 system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;overflow-wrap:anywhere}
main{max-width:760px;margin:0 auto;padding:16px}
a{color:var(--link)}
.top{padding-bottom:8px;border-bottom:1px solid var(--line);margin-bottom:16px}
h1{font-size:1.5rem;line-height:1.4}
section{margin-top:48px;padding-top:16px;border-top:1px solid var(--line)}
h2{font-size:1.3rem;line-height:1.4}
h3{font-size:1.1rem;line-height:1.5;margin-top:2rem}
img{max-width:100%;height:auto;border:1px solid var(--line);border-radius:4px}
.table-wrap{overflow-x:auto}
table{border-collapse:collapse}
th,td{border:1px solid var(--line);padding:6px 10px;text-align:left}
</style>
</head>
<body>
<main>
<div class="top"><a href="/">アプリに戻る</a></div>
${body}
</main>
</body>
</html>
`;
}
