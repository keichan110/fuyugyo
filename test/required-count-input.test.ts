import { describe, expect, it } from 'vitest';

import { normalizeRequiredCountInput } from '../src/features/shifts/components/required-count-input';

describe('必要人数入力の正規化', () => {
  it.each([
    [0, 0],
    [99, 99],
    [100, 99],
    [5999999, 99],
    ['0100', 99],
    ['007', 7],
    ['12345678901234567890', 99],
    ['', null],
    ['abc', null],
  ])('%s を %s に正規化する', (input, expected) => {
    expect(normalizeRequiredCountInput(input)).toBe(expected);
  });
});
