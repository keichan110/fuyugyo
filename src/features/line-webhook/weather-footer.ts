/**
 * 勤務日カードの天気フッターを組み立てる。見た目は Issue #518 の参照 JSON に従う。
 */

import type { Condition, DaySummary } from '@/features/weather/daily';
import {
  formatPrecipitation,
  formatStepTemperature,
  formatWindMax,
  pickConditions,
} from '@/features/weather/display';
import type { FlexBox, FlexComponent, FlexSpan } from '@/server/line/message';

/** 天気の絵文字。アプリの `ConditionIcon` と同じ対応にする */
const CONDITION_EMOJIS: Record<Condition, string> = {
  clear: '☀️',
  cloudy: '☁️',
  rain: '🌧️',
  sleet: '🌨️',
  snow: '❄️',
};
const FOOTER_BACKGROUND_COLOR = '#F4F7FA';
const TEMP_MAX_COLOR = '#C92A2A';
const TEMP_MIN_COLOR = '#1864AB';
const TEMP_SEPARATOR_COLOR = '#8A99A8';
const DETAIL_COLOR = '#6B7C8C';

/** 天気の絵文字を午前→午後の順に `→` でつなぐ。天気がなければ null */
function buildConditionText(day: DaySummary): FlexComponent | null {
  const conditions = pickConditions(day);
  if (conditions.length === 0) return null;
  return {
    type: 'text',
    text: conditions.map((condition) => CONDITION_EMOJIS[condition]).join('→'),
    size: 'lg',
    flex: 0,
    wrap: false,
  };
}

/** 最高・最低気温を赤・青の太字で `最高 / 最低` にする。どちらもなければ null */
function buildTemperatureText(day: DaySummary): FlexComponent | null {
  const { tempMaxC, tempMinC } = day;
  if (tempMaxC === null && tempMinC === null) return null;
  const contents: FlexSpan[] = [
    {
      type: 'span',
      text: formatStepTemperature(tempMaxC),
      color: TEMP_MAX_COLOR,
      weight: 'bold',
    },
    { type: 'span', text: ' / ', color: TEMP_SEPARATOR_COLOR },
    {
      type: 'span',
      text: formatStepTemperature(tempMinC),
      color: TEMP_MIN_COLOR,
      weight: 'bold',
    },
  ];
  return { type: 'text', size: 'md', flex: 0, wrap: false, contents };
}

/** 降水量・風速の1項目を作る */
function buildDetailText(text: string): FlexComponent {
  return { type: 'text', text, size: 'xs', color: DETAIL_COLOR, flex: 0, wrap: false };
}

/**
 * 日別サマリーから天気フッターを作る。
 * 1行目は天気の絵文字と気温、2行目は降水量と最大風速で、値のない項目と空の行は省く。
 *
 * @param day - 日別サマリー
 * @param linkUri - フッターをタップしたときに開く URL（アプリのシフト表）
 * @returns フッター。表示できる値が1つもなければ null
 */
export function buildWeatherFooter(day: DaySummary, linkUri: string): FlexBox | null {
  const summaryItems = [buildConditionText(day), buildTemperatureText(day)].filter(
    (item) => item !== null,
  );
  const precipitation = formatPrecipitation(day.precipitationMm);
  const wind = formatWindMax(day.windMaxMs);
  const detailItems = [
    precipitation === null ? null : buildDetailText(`降水量 ${precipitation}`),
    wind === null ? null : buildDetailText(`風速 ${wind}`),
  ].filter((item) => item !== null);

  const rows: FlexComponent[] = [];
  if (summaryItems.length > 0) {
    rows.push({
      type: 'box',
      layout: 'horizontal',
      spacing: 'md',
      alignItems: 'center',
      contents: summaryItems,
    });
  }
  if (detailItems.length > 0) {
    rows.push({ type: 'box', layout: 'horizontal', spacing: 'lg', contents: detailItems });
  }
  if (rows.length === 0) return null;

  return {
    type: 'box',
    layout: 'vertical',
    spacing: 'xs',
    paddingAll: '12px',
    paddingStart: '16px',
    backgroundColor: FOOTER_BACKGROUND_COLOR,
    action: { type: 'uri', uri: linkUri },
    contents: rows,
  };
}
