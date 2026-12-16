import { describe, expect, it } from 'vitest';

import { buildShiftsLiffUrl, parseLiffId } from '../src/features/liff/url';

const LIFF_ID = '1234567890-AbcdEfgh';

describe('LIFF URL', () => {
  it.each([`https://liff.line.me/${LIFF_ID}`, `https://liff.line.me/${LIFF_ID}/`])(
    '%s の LIFF ID を保持して、指定日のシフト表を開く',
    (liffUrl) => {
      expect(buildShiftsLiffUrl(liffUrl, '2026-12-24')).toBe(
        `https://liff.line.me/${LIFF_ID}/shifts?date=2026-12-24`,
      );
    },
  );

  it.each([
    undefined,
    '',
    `http://liff.line.me/${LIFF_ID}`,
    `https://example.com/${LIFF_ID}`,
    'https://liff.line.me/',
    `https://liff.line.me/${LIFF_ID}/path`,
    `https://liff.line.me/${LIFF_ID}?key=value`,
    `https://liff.line.me/${LIFF_ID}#fragment`,
  ])('%j は受け付けない', (liffUrl) => {
    expect(parseLiffId(liffUrl)).toBeNull();
    expect(buildShiftsLiffUrl(liffUrl, '2026-12-24')).toBeNull();
  });
});
