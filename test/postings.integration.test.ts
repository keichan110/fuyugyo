import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';

import { loadPostingDocuments } from '../src/features/postings/api';
import { parseDate } from '../src/lib/date';
import { createDb } from '../src/server/db/client';
import {
  departmentShiftTypes,
  instructors,
  shiftAssignments,
  shifts,
  shiftTypes,
} from '../src/server/db/schema';

/** 掲示用文書の生成（実 D1）。公開範囲・シーズン・種別順を検証する */

async function seedShift(
  date: string,
  shiftTypeId: string,
  instructorId: string | null,
  status: 'DRAFT' | 'PUBLISHED' = 'PUBLISHED',
): Promise<void> {
  const db = createDb(env.DB);
  const id = crypto.randomUUID();
  await db
    .insert(shifts)
    .values({ id, date: parseDate(date), departmentCode: 'ski', shiftTypeId, status });
  if (instructorId) {
    await db.insert(shiftAssignments).values({ shiftId: id, instructorId });
  }
}

describe('loadPostingDocuments', () => {
  beforeEach(async () => {
    const db = createDb(env.DB);
    await db.delete(shiftAssignments);
    await db.delete(shifts);
  });

  it('シーズン内の公開済み割当だけを、部門の種別表示順で載せる', async () => {
    const db = createDb(env.DB);
    await db.insert(shiftTypes).values([
      { id: 'general', name: '一般', isActive: true },
      { id: 'badge', name: 'バッジテスト', isActive: true },
    ]);
    await db.insert(departmentShiftTypes).values([
      { departmentCode: 'ski', shiftTypeId: 'general', sortOrder: 1 },
      { departmentCode: 'ski', shiftTypeId: 'badge', sortOrder: 2 },
    ]);
    await db
      .insert(instructors)
      .values({ id: 'i1', lastName: '佐藤', firstName: '健一', status: 'ACTIVE' });

    await seedShift('2026-08-31', 'general', 'i1');
    await seedShift('2026-12-21', 'badge', 'i1');
    await seedShift('2026-12-21', 'general', 'i1');
    await seedShift('2026-12-23', 'general', 'i1');
    await seedShift('2026-12-22', 'general', 'i1', 'DRAFT');
    await seedShift('2026-12-24', 'general', null);
    await seedShift('2027-01-05', 'general', 'i1', 'DRAFT');

    const documents = await loadPostingDocuments(db, '2026-12-22');

    expect(documents.map((document) => document.departmentCode)).toEqual(['ski']);
    const html = documents[0]?.html ?? '';
    expect(html).toContain('公開済みの割当 12/21〜12/23');
    expect(html.indexOf('一般 (1)')).toBeLessThan(html.indexOf('バッジテスト (1)'));
    // 未公開のみの日は空欄になる
    expect(html).toContain(
      'data-date="2026-12-22"><div class="date">22（火）</div><div class="assign"></div>',
    );
    expect(html).not.toContain('data-date="2026-12-24"');
  });

  it('公開済みの割当がなければ空配列を返す', async () => {
    await expect(loadPostingDocuments(createDb(env.DB), '2026-12-22')).resolves.toEqual([]);
  });
});
