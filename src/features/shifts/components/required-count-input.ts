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

/**
 * 必要人数の NumberInput に渡す isAllowed を作る。
 * 上限を超える入力は受け付けずに表示を直前の値へ戻し、代わりに上限値を確定させる。
 * 正規化だけでは、状態が既に上限値のとき表示だけが上限超えのまま残るため、入力自体を止める。
 */
export function createRequiredCountIsAllowed(
  onClamp: (value: number) => void,
): (values: { floatValue: number | undefined }) => boolean {
  return ({ floatValue }) => {
    if (floatValue !== undefined && floatValue > MAX_REQUIRED_COUNT) {
      onClamp(MAX_REQUIRED_COUNT);
      return false;
    }
    return true;
  };
}
