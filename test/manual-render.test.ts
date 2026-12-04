import { describe, expect, it } from 'vitest';

import { renderManualPage, type ManualSource } from '../scripts/manual/render';
import { getGuideLinks } from '../src/routes/components/guide-links';

const README = '# ガイド\n\n導入です。\n\n1. [はじめに](intro.md)\n2. [使う](use.md)\n';

/** 最小の原稿を作る。章の本文だけ差し替えられる */
function source(overrides: Partial<ManualSource> = {}): ManualSource {
  return {
    role: 'member',
    readme: README,
    chapters: {
      intro: '# はじめに\n\n## 手順\n\n本文\n\n[目次に戻る](README.md) · [使う](use.md)\n',
      use: '# 使う\n\n![図](images/use/a.png)\n',
    },
    ...overrides,
  };
}

describe('renderManualPage', () => {
  it('目次と章間リンクをページ内リンクにし、章を1ページに並べる', () => {
    const { html } = renderManualPage(source());

    expect(html).toContain('<nav id="toc" aria-label="目次">');
    expect(html).toContain('<li><a href="#intro">はじめに</a></li>');
    expect(html).toContain('<section id="use">');
    expect(html).toContain('<a href="#toc">目次に戻る</a>');
    expect(html).toContain('<a href="#use">使う</a>');
    // 章の見出しは1段下げ、ページの h1 は題名だけにする
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('<h2>はじめに</h2>');
    expect(html).toContain('<h3>手順</h3>');
  });

  it('noindex と、アプリへ戻るリンク、スマホ幅で収まる設定を含む', () => {
    const { html } = renderManualPage(source());

    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain('<a href="/">アプリに戻る</a>');
    expect(html).toContain('name="viewport" content="width=device-width, initial-scale=1"');
    expect(html).toContain('img{max-width:100%');
  });

  it('使用する画像だけを、ロールの配信パスで返す', () => {
    const { html, images } = renderManualPage(source());

    expect(html).toContain('src="/manual/member/images/use/a.png"');
    expect(images).toEqual([
      {
        sourcePath: 'docs/manual/member/images/use/a.png',
        publicPath: '/manual/member/images/use/a.png',
      },
    ]);
  });

  it('メンバー向けのリッチメニュー画像は、メンバー向けにだけ配信する', () => {
    const rich = '![メニュー](../../../scripts/line-rich-menu/assets/instructor.jpg)';
    const member = renderManualPage(source({ chapters: { intro: rich, use: '# 使う' } }));

    expect(member.images.map((image) => image.sourcePath)).toEqual([
      'scripts/line-rich-menu/assets/instructor.jpg',
    ]);
    expect(() =>
      renderManualPage(source({ role: 'manager', chapters: { intro: rich, use: '# 使う' } })),
    ).toThrow('許可されていません');
  });

  it('マネージャー向けからメンバー向けへのリンクは公開 URL にする', () => {
    const manager = source({
      role: 'manager',
      chapters: { intro: '[メンバー向け](../member/README.md)', use: '# 使う' },
    });

    expect(renderManualPage(manager).html).toContain('<a href="/manual/member/">メンバー向け</a>');
    expect(() => renderManualPage(source({ chapters: manager.chapters }))).toThrow(
      '参照先が解決できません',
    );
  });

  it('生 HTML は無効で、危険なスキームのリンクは作らない', () => {
    const { html } = renderManualPage(
      source({
        chapters: {
          intro: '<script>alert(1)</script>\n\n[x](javascript:alert(1))\n',
          use: '# 使う',
        },
      }),
    );

    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('href="javascript:');
  });

  it('表は横スクロールできるラッパーで包む', () => {
    const { html } = renderManualPage(
      source({ chapters: { intro: '| a | b |\n| - | - |\n| 1 | 2 |\n', use: '# 使う' } }),
    );

    expect(html).toContain('<div class="table-wrap"><table>');
    expect(html).toContain('</table>\n</div>');
  });

  it.each([
    [
      '存在しない章へのリンク',
      { intro: '[x](missing.md)', use: '# 使う' },
      '参照先が解決できません',
    ],
    ['章内のページ内リンク', { intro: '[x](#nowhere)', use: '# 使う' }, '参照先が解決できません'],
    [
      '外部の画像',
      { intro: '![x](https://example.com/a.png)', use: '# 使う' },
      '許可されていません',
    ],
    [
      '上位ディレクトリの画像',
      { intro: '![x](../../secret.png)', use: '# 使う' },
      '許可されていません',
    ],
    [
      '別ロールの画像',
      { intro: '![x](../manager/images/a/b.png)', use: '# 使う' },
      '許可されていません',
    ],
  ])('%sは例外にする', (_label, chapters, message) => {
    expect(() => renderManualPage(source({ chapters }))).toThrow(message);
  });

  it('目次に載っていない章や、原稿のない目次項目は例外にする', () => {
    expect(() =>
      renderManualPage(source({ chapters: { ...source().chapters, extra: '# 追加' } })),
    ).toThrow('目次に載っていない章');
    expect(() => renderManualPage(source({ chapters: { intro: '# はじめに' } }))).toThrow(
      '存在しない章',
    );
  });
});

describe('getGuideLinks', () => {
  it('MEMBER にはメンバー向けだけを返す', () => {
    expect(getGuideLinks('MEMBER')).toEqual([{ href: '/manual/member/', label: '使い方ガイド' }]);
  });

  it.each(['MANAGER', 'ADMIN'] as const)(
    '%s にはメンバー向けに続けてマネージャー向けを返す',
    (role) => {
      expect(getGuideLinks(role)).toEqual([
        { href: '/manual/member/', label: '使い方ガイド' },
        { href: '/manual/manager/', label: '使い方ガイド（マネージャー）' },
      ]);
    },
  );
});
