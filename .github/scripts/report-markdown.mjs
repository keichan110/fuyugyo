/**
 * CI・リリースのレポート（PR コメント・Actions Summary）で共有する Markdown 生成部品。
 * 見出しと状態は日本語で統一し、外部由来の文字列（エラー原文・ファイル名・テスト名）が
 * 表・コードブロックを壊したり、メンションや HTML を意図せず有効にしたりしないよう、必ずここを経由して埋め込む。
 */

/** 状態ごとの絵文字と日本語ラベル。`missing` は診断データを取得できなかった状態 */
export const STATUSES = {
  success: { icon: '✅', label: '成功' },
  failure: { icon: '❌', label: '失敗' },
  cancelled: { icon: '🚫', label: 'キャンセル' },
  skipped: { icon: '⏭️', label: 'スキップ' },
  missing: { icon: '⚠️', label: 'データなし' },
  stale: { icon: '⚠️', label: '古いデータ' },
  pending: { icon: '⏳', label: '未完了' },
};

/**
 * 状態を「絵文字 + 日本語ラベル」にする。未知の状態は欠落として扱い、成功に見せない。
 *
 * @param {string} status {@link STATUSES} のキー
 * @returns {string} 例: `✅ 成功`
 */
export function statusLabel(status) {
  const { icon, label } = STATUSES[status] ?? STATUSES.missing;
  return `${icon} ${label}`;
}

/** ANSI エスケープ（色・カーソル制御）を取り除く */
export function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return String(text).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

/** 末尾から指定行数だけを残す */
export function tailLines(text, count) {
  const lines = String(text).split('\n');
  return lines.length <= count ? lines.join('\n') : lines.slice(-count).join('\n');
}

/**
 * 文字数の上限に収める。超えたときは末尾側（エラーの要約が出やすい側）を残す。
 *
 * @param {string} text
 * @param {number} limit 残す最大文字数
 * @returns {{ text: string, truncated: boolean }}
 */
export function truncateTail(text, limit) {
  const value = String(text);
  return value.length <= limit
    ? { text: value, truncated: false }
    : { text: value.slice(value.length - limit), truncated: true };
}

/** 最長のバッククォート連続長 */
function longestBacktickRun(text) {
  return Math.max(0, ...(String(text).match(/`+/g) ?? []).map((run) => run.length));
}

/**
 * インラインコードにする。内容のバッククォートに負けない区切りを選び、改行は空白にする。
 *
 * @param {string} text
 * @returns {string}
 */
export function inlineCode(text) {
  const value = String(text).replace(/\s*\n\s*/g, ' ');
  const fence = '`'.repeat(longestBacktickRun(value) + 1);
  const pad = value.startsWith('`') || value.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${value}${pad}${fence}`;
}

/**
 * コードブロックにする。内容に含まれるバッククォート列より長い区切りを使い、ブロックから抜け出させない。
 * ブロック内ではメンションや HTML は展開されない。
 *
 * @param {string} text
 * @param {string} [language]
 * @returns {string}
 */
export function codeBlock(text, language = '') {
  const value = String(text).replace(/\s+$/, '');
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(value) + 1));
  return `${fence}${language}\n${value}\n${fence}`;
}

/** 表のセルに入れる文字列から、列を壊す `|` と改行を取り除く */
export function escapeCell(text) {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\s*\r?\n\s*/g, ' ');
}

/**
 * Markdown の表にする。セルは {@link escapeCell} 済みの文字列として扱うので、
 * 呼び出し側でインラインコード等にする場合はその後で渡す（`|` を含む値は {@link inlineCode} の後でも壊れるため
 * このモジュールのセル用ヘルパー {@link cell} を使う）。
 *
 * @param {string[]} headers
 * @param {string[][]} rows
 * @param {('left'|'right')[]} [aligns]
 * @returns {string}
 */
export function table(headers, rows, aligns = []) {
  const separator = headers.map((_, index) => (aligns[index] === 'right' ? '---:' : '---'));
  return [
    `| ${headers.join(' | ')} |`,
    `| ${separator.join(' | ')} |`,
    ...rows.map((row) => `| ${row.join(' | ')} |`),
  ].join('\n');
}

/** 表のセル用に、インラインコード化したうえで `|` を逃がす */
export function cell(text) {
  return escapeCell(inlineCode(text));
}

/** リンクにする。ラベルの角括弧は逃がす。URL が無ければラベルだけを返す */
export function link(label, url) {
  const text = String(label).replace(/[[\]]/g, '\\$&');
  return url ? `[${text}](${url})` : text;
}

/** コミット SHA を 7 桁に短縮する */
export function shortSha(sha) {
  return String(sha ?? '').slice(0, 7);
}

/** ミリ秒を `1分23秒` のような表記にする */
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '-';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}秒`;
  return `${Math.floor(seconds / 60)}分${String(seconds % 60).padStart(2, '0')}秒`;
}

/** 開いたままのコードブロックの区切りを返す（無ければ空文字） */
function openFence(markdown) {
  let open = '';
  for (const line of markdown.split('\n')) {
    const matched = /^(`{3,})/.exec(line);
    if (!matched) continue;
    if (open === '') open = matched[1];
    else if (line.trim() === open) open = '';
  }
  return open;
}

/**
 * 全体が文字数の上限を超えないよう、末尾を切り詰めて案内を付ける。
 * GitHub のコメントは 65,536 文字までで、超えると投稿が失敗するため、投稿前に必ず通す。
 *
 * @param {string} markdown
 * @param {number} limit
 * @param {string} notice 切り詰めたときに末尾へ足す案内
 * @returns {string}
 */
export function fitMarkdown(markdown, limit, notice) {
  if (markdown.length <= limit) return markdown;
  // コードブロックの途中で切ると以降の表示が崩れるため、直前の改行で切り、開いた区切りは閉じる。
  // 区切りの長さは内容によって変わるため、閉じ分と案内の分を余裕として確保する。
  const reserve = notice.length + 64;
  let head = markdown.slice(0, Math.max(0, limit - reserve));
  head = head.slice(0, head.lastIndexOf('\n') + 1 || head.length);
  const fence = openFence(head);
  // 折りたたみ（<details>）の途中で切れた場合も閉じる
  const unclosed =
    (head.match(/<details>/g) ?? []).length - (head.match(/<\/details>/g) ?? []).length;
  return `${head.trimEnd()}\n${fence ? `${fence}\n` : ''}${'</details>\n'.repeat(Math.max(0, unclosed))}\n${notice}`;
}
