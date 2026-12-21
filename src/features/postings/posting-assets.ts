/**
 * 掲示用シフト表の HTML に埋め込む印刷用 CSS と組版スクリプト。
 * 外部リソースを参照せず、HTML 単体で組版できるようにする。
 */

/** A4 縦・2段組の印刷用スタイル */
export const POSTING_STYLES = `
@page { size: A4 portrait; margin: 0; }
* { box-sizing: border-box; }
body { margin: 0; color: #19242e; font: 10pt/1.36 "Noto Sans CJK JP", "Noto Sans JP", "Hiragino Sans", sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.sheet { width: 210mm; height: 297mm; padding: 11mm 12mm; display: flex; flex-direction: column; overflow: hidden; break-after: page; }
.sheet:last-of-type { break-after: auto; }
header { border-bottom: 2px solid #17665e; padding-bottom: 3mm; margin-bottom: 4mm; }
h1 { margin: 0 0 2mm; font-size: 20pt; color: #15453f; }
.meta { display: flex; justify-content: space-between; gap: 3mm; }
.body { flex: 1; min-height: 0; }
.block + .block { margin-top: 4mm; }
h2 { margin: 0 0 1mm; padding: 1mm 2mm; font-size: 12pt; background: #1b6258; color: #fff; }
.columns { display: grid; grid-template-columns: repeat(2, 90mm); column-gap: 6mm; align-items: start; }
.measure { position: absolute; visibility: hidden; width: 90mm; }
footer { padding-top: 3mm; text-align: right; }
.row { display: grid; grid-template-columns: 24mm minmax(0, 1fr); min-height: 6.2mm; border-bottom: 1px solid #b5bbc0; break-inside: avoid; }
.row.week { border-top: 2px solid #62676d; }
.date, .assign { min-width: 0; padding: 1.2mm 1mm; }
.date { font-weight: bold; white-space: nowrap; }
.blue .date { color: #234675; background-color: #e2ebf9; }
.red .date { color: #76352b; background-color: #f5dfd7; }
.group + .group { margin-top: 1mm; }
.group strong, .group span { display: inline-block; }
.group strong { font-size: 8.5pt; padding: 0 1mm; border: 1px solid #65827b; border-radius: 2px; color: #234e46; background: #f1f7f5; }
.group + .group strong { border-color: #907d4c; color: #59491e; background: #faf3dc; }
.past > div { background-image: repeating-linear-gradient(135deg, transparent 0 4px, rgba(0, 0, 0, 0.08) 4px 6px); }
.past .assign, .past .group strong { color: #515861; }
`;

/**
 * 組版スクリプト。フォントの読み込み後に日付行の高さを実測し、月ごとに左右2段へ分けて
 * A4 のページに配置する。各ページの月ブロックでは左右の高さの差が最小になる日付境界を選ぶ。
 * 完了すると `<html data-layout="ready">`、組版できないと `data-layout="error"` になる。
 * PDF 化する側は `ready` を待ってから出力する。
 */
export const POSTING_LAYOUT_SCRIPT = `
(async () => {
  const root = document.documentElement;
  const element = (tag, className) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  };
  // 左右の段がともに limit に収まる最大の行数と、左右の差が最小になる境界を返す
  const fit = (heights, limit) => {
    const sums = [0];
    for (const height of heights) sums.push(sums[sums.length - 1] + height);
    for (let count = heights.length; count > 0; count -= 1) {
      let best = null;
      for (let split = 1; split <= count; split += 1) {
        const left = sums[split];
        const right = sums[count] - left;
        if (left > limit || right > limit) continue;
        const difference = Math.abs(left - right);
        if (best === null || difference <= best.difference) best = { split, difference };
      }
      if (best !== null) return { count, split: best.split };
    }
    return { count: 0, split: 0 };
  };

  try {
    await document.fonts.ready;
    const source = document.getElementById('source');
    const header = source.querySelector('header');
    const measure = element('div', 'measure');
    document.body.append(measure);

    const sheets = [];
    let body = null;
    const addSheet = () => {
      const sheet = element('section', 'sheet');
      body = element('div', 'body');
      // ページ番号は後で書くため、仮の文字を入れて本文の高さを先に確定させる
      const footer = element('footer');
      footer.textContent = '0 / 0';
      sheet.append(header.cloneNode(true), body, footer);
      document.body.append(sheet);
      sheets.push(sheet);
    };
    addSheet();

    for (const month of source.querySelectorAll('.month')) {
      const title = month.querySelector('h2');
      let rows = Array.from(month.querySelectorAll('.row'));
      while (rows.length > 0) {
        const block = element('div', 'block');
        const columns = element('div', 'columns');
        const left = element('div');
        const right = element('div');
        columns.append(left, right);
        block.append(title.cloneNode(true), columns);
        body.append(block);

        measure.replaceChildren(...rows);
        const heights = rows.map((row) => row.getBoundingClientRect().height);
        const limit = body.getBoundingClientRect().bottom - columns.getBoundingClientRect().top - 0.5;
        const { count, split } = fit(heights, limit);
        if (count === 0) {
          block.remove();
          // 空のページにも入らない行は分割できないため、欠けた紙面を出さずに失敗させる
          if (body.childElementCount === 0) throw new Error('日付行がページに収まりません');
          addSheet();
          continue;
        }
        left.append(...rows.slice(0, split));
        right.append(...rows.slice(split, count));
        rows = rows.slice(count);
        if (rows.length > 0) addSheet();
      }
    }

    sheets.forEach((sheet, index) => {
      sheet.querySelector('footer').textContent = index + 1 + ' / ' + sheets.length;
    });
    measure.remove();
    source.remove();
    root.dataset.layout = 'ready';
  } catch (error) {
    root.dataset.layout = 'error';
    console.error(error);
  }
})();
`;
