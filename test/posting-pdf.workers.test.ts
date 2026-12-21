import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';

import type { PostingDocument } from '../src/features/postings/posting-documents';
import {
  renderPostingPdf,
  savePostingPdf,
  type PostingPdfRenderer,
} from '../src/features/postings/posting-pdf';

/** 掲示用 PDF の保存テスト（ローカル R2 を使い、PDF 変換は差し替える） */

// テストごとに内容を変えて、R2 上のキーが重ならないようにする
function postingDocument(overrides: Partial<PostingDocument> = {}): PostingDocument {
  return {
    departmentCode: 'ski',
    seasonStartYear: 2026,
    createdDate: '2026-12-21',
    html: `<p>佐藤 健一 ${crypto.randomUUID()}</p>`,
    ...overrides,
  };
}

function renderer(body = 'pdf') {
  return vi.fn<PostingPdfRenderer>(async () => new TextEncoder().encode(body));
}

async function storedText(key: string) {
  const object = await env.POSTINGS_BUCKET.get(key);
  return object === null ? null : await object.text();
}

describe('savePostingPdf', () => {
  it('HTML を変換して application/pdf として保存し、キーを返す', async () => {
    const document = postingDocument({ html: 'abc' });
    const render = renderer();

    const key = await savePostingPdf(env, document, render);

    expect(key).toBe(
      'postings/2026/ski/2026-12-21/ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.pdf',
    );
    // バインディングは RPC スタブで整形できないため、HTML の引数だけを確かめる
    expect(render.mock.calls[0]?.[1]).toBe('abc');
    expect((await env.POSTINGS_BUCKET.head(key))?.httpMetadata?.contentType).toBe(
      'application/pdf',
    );
    expect(await storedText(key)).toBe('pdf');
  });

  it('同じ文書の再発行は変換せず、保存済みの PDF を再利用する', async () => {
    const document = postingDocument();
    const first = await savePostingPdf(env, document, renderer('first'));
    const render = renderer('second');

    await expect(savePostingPdf(env, document, render)).resolves.toBe(first);
    expect(render).not.toHaveBeenCalled();
    expect(await storedText(first)).toBe('first');
  });

  it('作成日・内容・部門・シーズンが違えば別のキーに保存する', async () => {
    const base = postingDocument();
    const documents: PostingDocument[] = [
      base,
      { ...base, createdDate: '2026-12-22' },
      { ...base, html: `${base.html} ` },
      { ...base, departmentCode: 'snowboard' },
      { ...base, seasonStartYear: 2027 },
    ];

    const keys = [];
    for (const document of documents) {
      keys.push(await savePostingPdf(env, document, renderer()));
    }

    expect(new Set(keys).size).toBe(documents.length);
  });

  it('変換中に先着の保存があれば上書きしない', async () => {
    const document = postingDocument();
    let firstKey = '';
    const late = vi.fn<PostingPdfRenderer>(async () => {
      firstKey = await savePostingPdf(env, document, renderer('first'));
      return new TextEncoder().encode('late');
    });

    const key = await savePostingPdf(env, document, late);

    expect(key).toBe(firstKey);
    expect(await storedText(key)).toBe('first');
  });

  it('変換に失敗したら元の例外を含まないエラーにして保存せず、再試行できる', async () => {
    const document = postingDocument();

    const error = await savePostingPdf(env, document, async () => {
      throw new Error(`rendering failed: ${document.html}`);
    }).catch((caught: unknown) => caught);

    expect(error).toEqual(new Error('掲示用PDFの生成に失敗しました'));
    expect(error).not.toHaveProperty('cause');
    const render = renderer();
    const key = await savePostingPdf(env, document, render);
    expect(render).toHaveBeenCalledOnce();
    expect(await storedText(key)).toBe('pdf');
  });

  it.each(['head', 'put'] as const)(
    'R2 の %s に失敗したら固定メッセージのエラーにする',
    async (method) => {
      const spy = vi
        .spyOn(env.POSTINGS_BUCKET, method)
        .mockRejectedValueOnce(new Error('R2 の内部エラー'));

      await expect(savePostingPdf(env, postingDocument(), renderer())).rejects.toEqual(
        new Error('掲示用PDFの保存に失敗しました'),
      );

      spy.mockRestore();
    },
  );
});

describe('renderPostingPdf', () => {
  function fakeBrowser(layout: 'ready' | 'error') {
    const page = {
      setContent: vi.fn(async () => {}),
      waitForSelector: vi.fn(async () => null),
      $: vi.fn(async (selector: string) => (selector.includes(layout) ? {} : null)),
      pdf: vi.fn(async () => new TextEncoder().encode('pdf')),
    };
    const browser = { newPage: vi.fn(async () => page), close: vi.fn(async () => {}) };
    return { page, browser, launch: async () => browser };
  }

  it('組版の完了後に A4 縦・背景ありで出力し、ブラウザーを閉じる', async () => {
    const { page, browser, launch } = fakeBrowser('ready');

    await renderPostingPdf(env.POSTINGS_BROWSER, '<p></p>', launch);

    expect(page.pdf).toHaveBeenCalledWith({
      format: 'a4',
      printBackground: true,
      preferCSSPageSize: true,
    });
    expect(browser.close).toHaveBeenCalledOnce();
  });

  it('組版できなければ出力せずに失敗し、ブラウザーを閉じる', async () => {
    const { page, browser, launch } = fakeBrowser('error');

    await expect(renderPostingPdf(env.POSTINGS_BROWSER, '<p></p>', launch)).rejects.toThrow();

    expect(page.pdf).not.toHaveBeenCalled();
    expect(browser.close).toHaveBeenCalledOnce();
  });
});
