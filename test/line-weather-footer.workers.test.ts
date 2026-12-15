import { describe, expect, it } from 'vitest';

import { buildWeatherFooter } from '../src/features/line-webhook/weather-footer';
import type { DaySummary } from '../src/features/weather/daily';
import type { FlexBox, FlexComponent } from '../src/server/line/message';

const LINK_URI = 'https://app.example.com/shifts';

function day(overrides: Partial<DaySummary> = {}): DaySummary {
  return {
    date: '2027-01-09',
    morning: 'snow',
    afternoon: 'cloudy',
    tempMaxC: -2,
    tempMinC: -8,
    precipitationMm: 4,
    windMaxMs: 7,
    ...overrides,
  };
}

const EMPTY: Partial<DaySummary> = {
  morning: null,
  afternoon: null,
  tempMaxC: null,
  tempMinC: null,
  precipitationMm: null,
  windMaxMs: null,
};

/** フッターの行（ボックス）を取り出す。 */
function rowsOf(footer: FlexBox | null): FlexBox[] {
  if (!footer) throw new Error('フッターがありません');
  return footer.contents.flatMap((row) => (row.type === 'box' ? [row] : []));
}

/** 要素の表示文字列を取り出す。span は連結する。 */
function textOf(component: FlexComponent | undefined): string {
  if (component?.type !== 'text') throw new Error('テキストではありません');
  return component.contents
    ? component.contents.map((span) => span.text ?? '').join('')
    : (component.text ?? '');
}

/** 1行目の絵文字と気温の文字列を返す。 */
function summaryTexts(footer: FlexBox | null): string[] {
  return (rowsOf(footer)[0]?.contents ?? []).map(textOf);
}

describe('天気の絵文字', () => {
  it.each([
    ['clear', '☀️'],
    ['cloudy', '☁️'],
    ['rain', '🌧️'],
    ['sleet', '🌨️'],
    ['snow', '❄️'],
  ] as const)('%s は %s で表す', (condition, emoji) => {
    const footer = buildWeatherFooter(day({ morning: condition, afternoon: condition }), LINK_URI);
    expect(summaryTexts(footer)[0]).toBe(emoji);
  });

  it('午前と午後が異なれば午前→午後の順に並べる', () => {
    expect(summaryTexts(buildWeatherFooter(day(), LINK_URI))[0]).toBe('❄️→☁️');
  });

  it('同じ天気や片方だけのときは1つにする', () => {
    const same = day({ morning: 'rain', afternoon: 'rain' });
    expect(summaryTexts(buildWeatherFooter(same, LINK_URI))[0]).toBe('🌧️');
    const onlyAfternoon = day({ morning: null, afternoon: 'clear' });
    expect(summaryTexts(buildWeatherFooter(onlyAfternoon, LINK_URI))[0]).toBe('☀️');
  });

  it('天気がなければ気温だけを出す', () => {
    const footer = buildWeatherFooter(day({ morning: null, afternoon: null }), LINK_URI);
    expect(summaryTexts(footer)).toEqual(['-2° / -8°']);
  });
});

describe('気温', () => {
  const temperature = (overrides: Partial<DaySummary>) =>
    summaryTexts(
      buildWeatherFooter(day({ morning: null, afternoon: null, ...overrides }), LINK_URI),
    );

  it('最高を赤、最低を青の太字にし、間の区切りはグレーにする', () => {
    const [, temp] = rowsOf(buildWeatherFooter(day(), LINK_URI))[0]?.contents ?? [];
    expect(temp).toMatchObject({
      contents: [
        { text: '-2°', color: '#C92A2A', weight: 'bold' },
        { text: ' / ', color: '#8A99A8' },
        { text: '-8°', color: '#1864AB', weight: 'bold' },
      ],
    });
  });

  it('整数に丸め、丸めた負のゼロは 0 にする', () => {
    expect(temperature({ tempMaxC: 3.6, tempMinC: -0.4 })).toEqual(['4° / 0°']);
    expect(temperature({ tempMaxC: -0.2, tempMinC: -0.6 })).toEqual(['0° / -1°']);
  });

  it('片側が欠けていれば - にする', () => {
    expect(temperature({ tempMaxC: null })).toEqual(['- / -8°']);
    expect(temperature({ tempMinC: null })).toEqual(['-2° / -']);
  });

  it('両方欠けていれば気温を出さない', () => {
    const footer = buildWeatherFooter(day({ tempMaxC: null, tempMinC: null }), LINK_URI);
    expect(summaryTexts(footer)).toEqual(['❄️→☁️']);
  });
});

describe('降水量と風速', () => {
  const details = (overrides: Partial<DaySummary>) =>
    (rowsOf(buildWeatherFooter(day(overrides), LINK_URI))[1]?.contents ?? []).map(textOf);

  it('降水量は小数一桁、風速は整数で出す', () => {
    expect(details({ precipitationMm: 4.26, windMaxMs: 6.5 })).toEqual([
      '降水量 4.3mm',
      '風速 7m/s',
    ]);
  });

  it('降水量ゼロも出す', () => {
    expect(details({ precipitationMm: 0 })).toEqual(['降水量 0.0mm', '風速 7m/s']);
  });

  it('欠けた項目だけを省く', () => {
    expect(details({ precipitationMm: null })).toEqual(['風速 7m/s']);
    expect(details({ windMaxMs: null })).toEqual(['降水量 4.0mm']);
  });

  it('両方欠けていれば2行目ごと出さない', () => {
    const footer = buildWeatherFooter(day({ precipitationMm: null, windMaxMs: null }), LINK_URI);
    expect(rowsOf(footer)).toHaveLength(1);
  });

  it('1行目の値がなくても2行目だけで出す', () => {
    const footer = buildWeatherFooter(
      day({ morning: null, afternoon: null, tempMaxC: null, tempMinC: null }),
      LINK_URI,
    );
    expect(rowsOf(footer)).toHaveLength(1);
    expect(textOf(rowsOf(footer)[0]?.contents[0])).toBe('降水量 4.0mm');
  });
});

describe('フッターなしになる日', () => {
  it('天気・気温・降水量・風速がすべて欠けた日は null', () => {
    expect(buildWeatherFooter(day(EMPTY), LINK_URI)).toBeNull();
  });
});
