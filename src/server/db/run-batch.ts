import type { BatchItem } from 'drizzle-orm/batch';

import type { Database } from './client';

/**
 * 動的に組み立てた命令を、順序を保ったまま単一の D1 batch で実行する。
 * 命令が空なら DB を呼び出さない。例外は変換せず、同じオブジェクトのまま呼び出し元へ伝搬する。
 *
 * @param db - Drizzle クライアント
 * @param operations - 実行する命令（実行順）
 */
export async function runBatch(
  db: Database,
  operations: readonly BatchItem<'sqlite'>[],
): Promise<void> {
  // db.batch は空でない配列を要求するため、先頭を分離して空を判定する
  const [head, ...rest] = operations;
  if (!head) {
    return;
  }
  await db.batch([head, ...rest]);
}
