/**
 * 掲示用文書の PDF 化と R2 への保存（サーバー専用）。公開ルートは持たず、認可は呼び出し元が担当する。
 */

import puppeteer, { type BrowserWorker, type PDFOptions } from '@cloudflare/puppeteer';

import type { Env } from '@/server/types';

import type { PostingDocument } from './posting-documents';

/** HTML を PDF のバイト列に変換する関数 */
export type PostingPdfRenderer = (browser: BrowserWorker, html: string) => Promise<Uint8Array>;

/** PDF 化に使うブラウザー操作だけを持つ型（Puppeteer の Browser が満たす） */
type PdfBrowser = {
  newPage: () => Promise<{
    setContent: (html: string) => Promise<unknown>;
    waitForSelector: (selector: string) => Promise<unknown>;
    $: (selector: string) => Promise<unknown>;
    pdf: (options: PDFOptions) => Promise<Uint8Array>;
  }>;
  close: () => Promise<unknown>;
};

/**
 * Browser Run で HTML を開き、組版の完了を待って A4 縦の PDF にする。
 *
 * @param binding - Browser Run のバインディング
 * @param html - 掲示用シフト表の HTML 文書
 * @param launch - ブラウザーの起動関数（テストで差し替える）
 * @returns PDF のバイト列
 * @throws 起動・読み込み・変換に失敗した場合と、組版できなかった場合
 */
export async function renderPostingPdf(
  binding: BrowserWorker,
  html: string,
  launch: (binding: BrowserWorker) => Promise<PdfBrowser> = (target) => puppeteer.launch(target),
): Promise<Uint8Array> {
  const browser = await launch(binding);
  try {
    const page = await browser.newPage();
    await page.setContent(html);
    // 埋め込みスクリプトが組版を終えると data-layout が付く。失敗も待って、時間切れを避ける
    await page.waitForSelector('html[data-layout]');
    if ((await page.$('html[data-layout="ready"]')) === null) {
      throw new Error('掲示用シフト表を組版できませんでした');
    }
    return await page.pdf({ format: 'a4', printBackground: true, preferCSSPageSize: true });
  } finally {
    await browser.close();
  }
}

/** E2E 用の決定的な PDF（1ページの空白）。Browser Run を使わずに発行から閲覧まで確認する */
const FIXTURE_PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj
trailer<</Root 1 0 R>>
%%EOF
`;

/**
 * 発行に使う PDF 変換関数を選ぶ。
 * 専用フラグがあり、かつループバック宛てのリクエストの場合だけ E2E 用の固定 PDF を返す。
 *
 * @param env - E2E 専用フラグ（本番では設定しない）
 * @param requestUrl - 受け付けたリクエストの URL
 * @returns PDF 変換関数
 */
export function selectPostingPdfRenderer(
  env: Pick<Env, 'POSTINGS_PDF_FIXTURE'>,
  requestUrl: string,
): PostingPdfRenderer {
  const { hostname } = new URL(requestUrl);
  const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1';
  if (env.POSTINGS_PDF_FIXTURE !== '1' || !isLoopback) return renderPostingPdf;
  return async () => new TextEncoder().encode(FIXTURE_PDF);
}

/** 部門・作成日・HTML の内容ごとに決まる保存先キーを作る。 */
async function postingPdfKey({
  seasonStartYear,
  departmentCode,
  createdDate,
  html,
}: PostingDocument): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(html));
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'));
  return `postings/${seasonStartYear}/${departmentCode}/${createdDate}/${hash.join('')}.pdf`;
}

/**
 * 掲示用文書を PDF にして R2 に保存する。同じ作成日・内容の PDF があれば変換せずに再利用する。
 * 既存のオブジェクトは上書きしないため、作成日時と削除予定は変わらない。
 *
 * 失敗時のエラーにはスタッフ名などが混ざらないよう、元の例外（`cause` を含む）を引き継がない。
 *
 * @param env - PDF の保存先と Browser Run のバインディング
 * @param document - 部門1つ分の掲示用文書
 * @param render - PDF 変換関数（テストで差し替える）
 * @returns 保存した（または保存済みの）R2 のキー
 * @throws 生成または保存に失敗した場合
 */
export async function savePostingPdf(
  env: Pick<Env, 'POSTINGS_BUCKET' | 'POSTINGS_BROWSER'>,
  document: PostingDocument,
  render: PostingPdfRenderer = renderPostingPdf,
): Promise<string> {
  const key = await postingPdfKey(document);
  const saveError = () => new Error('掲示用PDFの保存に失敗しました');

  const existing = await env.POSTINGS_BUCKET.head(key).catch(() => {
    throw saveError();
  });
  if (existing !== null) {
    return key;
  }

  const pdf = await render(env.POSTINGS_BROWSER, document.html).catch(() => {
    throw new Error('掲示用PDFの生成に失敗しました');
  });

  // 同じ内容の発行が重なった場合は先着を残す（条件不成立の put は何も書かない）
  await env.POSTINGS_BUCKET.put(key, pdf, {
    onlyIf: { etagDoesNotMatch: '*' },
    httpMetadata: { contentType: 'application/pdf' },
  }).catch(() => {
    throw saveError();
  });
  return key;
}
