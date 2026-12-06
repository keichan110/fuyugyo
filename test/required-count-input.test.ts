import { describe, expect, it, vi } from 'vitest';

import {
  createRequiredCountIsAllowed,
  normalizeRequiredCountInput,
} from '../src/features/shifts/components/required-count-input';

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

describe('必要人数入力の isAllowed', () => {
  it.each([[0], [99], [undefined]])('%s は受け付け、上限値を確定させない', (floatValue) => {
    const onClamp = vi.fn();
    expect(createRequiredCountIsAllowed(onClamp)({ floatValue })).toBe(true);
    expect(onClamp).not.toHaveBeenCalled();
  });

  it.each([[100], [1e19]])('%s は受け付けず、代わりに 99 を確定させる', (floatValue) => {
    const onClamp = vi.fn();
    expect(createRequiredCountIsAllowed(onClamp)({ floatValue })).toBe(false);
    expect(onClamp).toHaveBeenCalledWith(99);
  });
});
