/**
 * 掲示用シフト表の HTML 生成。紙面データから外部リソースのない HTML 文書を組み立てる。
 * 同じ入力からは常に同じ文字列になる。
 */

import { DEPARTMENT_LABELS } from '@/features/departments/schema';
import { seasonName } from '@/features/shifts/season';

import { POSTING_LAYOUT_SCRIPT, POSTING_STYLES } from './posting-assets';
import type { PostingGroup, PostingRow, PostingSheet } from './posting-sheet';

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** HTML の本文・属性値に埋め込めるようにエスケープする。 */
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

/** 「M/D」形式にする。 */
function monthDayLabel(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

/** 勤務枠1件を「種別 (人数) 担当者名…」にする。 */
function renderGroup({ shiftTypeName, instructorNames }: PostingGroup): string {
  const names = instructorNames.map((name) => `<span>${escapeHtml(name)}</span>`).join(' ');
  return `<div class="group"><strong>${escapeHtml(shiftTypeName)} (${instructorNames.length})</strong> ${names}</div>`;
}

/** 日付行1つ分を組み立てる。 */
function renderRow(row: PostingRow): string {
  const classNames = [
    'row',
    row.dayColor,
    row.isPast ? 'past' : undefined,
    row.isWeekStart ? 'week' : undefined,
  ]
    .filter((className) => className !== undefined)
    .join(' ');
  return `<div class="${classNames}" data-date="${escapeHtml(row.date)}"><div class="date">${escapeHtml(row.dateLabel)}</div><div class="assign">${row.groups.map(renderGroup).join('')}</div></div>`;
}

/**
 * 紙面データから掲示用シフト表の HTML 文書を組み立てる。
 * ページと段の割り付けは、埋め込みスクリプトがブラウザ上の実測で行う。
 *
 * @param sheet - 部門1つ分の紙面データ
 * @returns 単体で表示・印刷できる HTML 文書
 */
export function renderPostingHtml(sheet: PostingSheet): string {
  const title = `${DEPARTMENT_LABELS[sheet.departmentCode]}部門 掲示用シフト表`;
  const [year, month, day] = sheet.createdDate.split('-').map(Number);
  const header = `<header><h1>${escapeHtml(title)}</h1><div class="meta"><b>${escapeHtml(seasonName(sheet.seasonStartYear))}</b><span>公開済みの割当 ${monthDayLabel(sheet.firstDate)}〜${monthDayLabel(sheet.lastDate)}</span><span>作成日 ${year}/${month}/${day}</span></div></header>`;
  const months = sheet.months
    .map(
      (postingMonth) =>
        `<section class="month"><h2>${Number(postingMonth.month.slice(5, 7))}月</h2>${postingMonth.rows.map(renderRow).join('')}</section>`,
    )
    .join('');
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${POSTING_STYLES}</style></head><body><div id="source">${header}${months}</div><script>${POSTING_LAYOUT_SCRIPT}</script></body></html>`;
}
