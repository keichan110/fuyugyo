import { MAX_REQUIRED_COUNT } from '../schema';

/**
 * 必要人数の入力を上限内の整数へ正規化する。
 * Mantine の NumberInput は先頭ゼロ付きや14桁以上の整数を文字列で渡すことがある。
 */
export function normalizeRequiredCountInput(value: number | string): number | null {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0) return null;
    return Math.min(value, MAX_REQUIRED_COUNT);
  }

  if (!/^\d+$/.test(value)) return null;
  return Math.min(Number(value), MAX_REQUIRED_COUNT);
}
