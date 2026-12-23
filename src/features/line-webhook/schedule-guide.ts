/**
 * 勤務予定の返信に添える案内（生成時点と、最新の予定を開くボタン）を組み立てる。
 */

import { buildShiftsLiffUrl } from '@/features/liff/url';
import { JST_OFFSET_MS, parseDate, WEEKDAY_LABELS } from '@/lib/date';
import type { FlexComponent, LineMessage } from '@/server/line/message';

/** 勤務予定の返信。日付カードがある場合はカードと案内の2件、ない場合は案内の1件 */
export type ScheduleReply = [LineMessage] | [LineMessage, LineMessage];

/** 案内の入力 */
export type ScheduleGuideInput = {
  /** 返信を生成した日時 */
  generatedAt: Date;
  /** `LINE_LIFF_URL` の値。未設定または不正ならボタンを付けない */
  liffUrl: string | undefined;
  /** ボタンで開くシフト表の日付（YYYY-MM-DD） */
  date: string;
  /** 日付カードがない場合に、時点の上に表示する内容 */
  emptyContents?: FlexComponent[];
  /** 通知プレビューに出す代替テキスト。省略すると時点の文言になる */
  altText?: string;
};

/**
 * 暦日を返信の表記にする。
 *
 * @param date - 日付（YYYY-MM-DD）
 * @returns 「11/28（土）」の形の文字列
 */
export function formatScheduleDate(date: string): string {
  const day = parseDate(date);
  return `${day.getUTCMonth() + 1}/${day.getUTCDate()}（${WEEKDAY_LABELS[day.getUTCDay()]}）`;
}

/** 日時を日本時間の「12/24（木）19:30」の形にする。 */
function formatGeneratedAt(generatedAt: Date): string {
  // UTC の各値が日本時間の値になるようにずらす
  const jst = new Date(generatedAt.getTime() + JST_OFFSET_MS).toISOString();
  return `${formatScheduleDate(jst.slice(0, 10))}${jst.slice(11, 16)}`;
}

/**
 * 生成時点と「最新の予定を見る」ボタンの吹き出しを作る。
 *
 * @param input - 生成日時、LIFF URL、開く日付、日付カードがない場合の内容、代替テキスト
 * @returns 1枚のカードの Flex Message。LIFF URL が使えない場合はボタンなし
 */
export function buildScheduleGuide({
  generatedAt,
  liffUrl,
  date,
  emptyContents = [],
  altText,
}: ScheduleGuideInput): LineMessage {
  const asOf = `${formatGeneratedAt(generatedAt)}時点の予定です`;
  const contents: FlexComponent[] = [
    ...emptyContents,
    { type: 'text', text: `${asOf}。`, size: 'sm', color: '#425567', wrap: true },
  ];

  const uri = buildShiftsLiffUrl(liffUrl, date);
  if (uri) {
    contents.push({
      type: 'button',
      style: 'primary',
      color: '#17455C',
      height: 'sm',
      action: { type: 'uri', label: '最新の予定を見る', uri },
    });
  } else {
    // 設定の値は記録せず、固定の失敗種別だけを残す
    console.warn('[line-webhook] schedule link unavailable', { kind: 'liff_url' });
  }

  return {
    type: 'flex',
    altText: altText ?? asOf,
    contents: {
      type: 'bubble',
      size: 'mega',
      body: { type: 'box', layout: 'vertical', paddingAll: '16px', spacing: 'md', contents },
    },
  };
}
