import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gte,
  inArray,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';

import {
  DEPARTMENT_LABELS,
  departmentCodeSchema,
  type DepartmentCode,
} from '@/features/departments/schema';
import { addDays, formatDate, isValidCalendarDate, parseDate } from '@/lib/date';
import { scheduleMaximumDate, scheduleToday } from '@/lib/schedule-date-range';
import { resolveInstructorId } from '@/server/auth/resolve-instructor-id';
import { selectInstructorIdsWithFrameCertification } from '@/server/db/certification-requirements';
import { createDb } from '@/server/db/client';
import type { Database } from '@/server/db/client';
import { runBatch } from '@/server/db/run-batch';
import {
  certificationRequirements,
  certifications,
  departmentShiftTypes,
  instructorAvailabilities,
  instructorCertifications,
  instructors,
  shiftAssignments,
  shifts,
  shiftTypes,
  users,
} from '@/server/db/schema';
import {
  checkShiftRevision,
  guardShiftWrite,
  rethrowShiftWriteError,
} from '@/server/db/shift-writes';
import { requireAuth, requireRole, type AuthVariables } from '@/server/middleware/auth';
import { readRateLimit } from '@/server/middleware/rate-limit';
import type { Env } from '@/server/types';
import { jsonBody, parseDepartmentCode } from '@/server/validate';

import { groupShiftsByWorkingDay, summarizeShifts } from './aggregators';
import {
  buildShiftPublicationNotificationStatements,
  type FinalShiftSlot,
  type PublishingShift,
} from './publication-notifications/api';
import {
  dateStringSchema,
  instructorWorkloadQuerySchema,
  monthStringSchema,
  publishShiftsSchema,
  shiftAgendaDirectionSchema,
  upsertMonthlyAssignmentsSchema,
  type ShiftViewItem,
} from './schema';
import { buildSeasonStats } from './season-stats';
import { seasonRangeForDate } from './workload';

/** 保存・公開の対象月が翌年同月の上限を超えていないことを検証する。過去月は許可する。 */
function validateWritableMonth(month: string): void {
  const maximumDate = scheduleMaximumDate(scheduleToday());
  if (month > maximumDate.slice(0, 7)) {
    throw new HTTPException(400, { message: `シフトは ${maximumDate} まで指定できます` });
  }
}

/** インストラクター表示名（姓 名） */
function formatName(lastName: string, firstName: string): string {
  return `${lastName} ${firstName}`;
}

/** インストラクター表示名カナ（両方揃っているときのみ） */
function formatNameKana(lastNameKana: string | null, firstNameKana: string | null): string | null {
  if (lastNameKana && firstNameKana) {
    return `${lastNameKana} ${firstNameKana}`;
  }
  return null;
}

/** D1 のクエリあたりバインドパラメータ上限（100個）を超えないための、`inArray` 1回あたりの最大件数。 */
const MAX_IN_ARRAY_CHUNK_SIZE = 90;

// junction がない既存 Shift は可用性から外れていても表示する必要があるため、
// 可用種別を sortOrder 順、junction のない種別を名前順で末尾へ並べる。
const shiftViewOrder = [
  asc(shifts.date),
  asc(shifts.departmentCode),
  asc(sql`case when ${departmentShiftTypes.sortOrder} is null then 1 else 0 end`),
  asc(departmentShiftTypes.sortOrder),
  asc(shiftTypes.name),
  asc(shiftTypes.id),
];

/**
 * 配列を最大 `size` 件ずつのチャンクに分割する。
 * リクエスト由来の動的 ID リストを `inArray` に渡す前に使う。
 */
function chunkArray<T>(items: T[], size: number = MAX_IN_ARRAY_CHUNK_SIZE): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * `items` を {@link MAX_IN_ARRAY_CHUNK_SIZE} 件ずつに分け、チャンクごとのクエリを並列実行して
 * 入力チャンク順に平坦化した結果を返す。空配列ではクエリを発行しない。
 */
async function selectInChunks<T, R>(items: T[], query: (chunk: T[]) => Promise<R[]>): Promise<R[]> {
  const rowsByChunk = await Promise.all(chunkArray(items).map((chunk) => query(chunk)));
  return rowsByChunk.flat();
}

/** キーごとの Set に値を追加する（Set がなければ作る）。 */
function addToSetMap<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  const values = map.get(key);
  if (values) {
    values.add(value);
  } else {
    map.set(key, new Set([value]));
  }
}

/**
 * 指定された Instructor ID が全て実在するかを検証する（N+1 なし）。
 * 空配列は常に true。ID が多い場合はバインドパラメータ上限を超えないようチャンク分割して問い合わせる。
 * 割り当て対象の妥当性チェックに使う。
 */
async function allInstructorsExist(db: Database, ids: string[]): Promise<boolean> {
  // IN 句は重複 ID をユニーク行としてしか返さないため、事前に重複排除して件数比較を正しくする
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) {
    return true;
  }
  const rowsByChunk = await Promise.all(
    chunkArray(uniqueIds).map((chunk) =>
      db.select({ id: instructors.id }).from(instructors).where(inArray(instructors.id, chunk)),
    ),
  );
  return rowsByChunk.flat().length === uniqueIds.length;
}

/** 部門で利用できるシフト種別の枠 ID を取得する。利用できなければ undefined。 */
async function findFrameId(
  db: Database,
  departmentCode: string,
  shiftTypeId: string,
): Promise<string | undefined> {
  const [frame] = await db
    .select({ id: departmentShiftTypes.id })
    .from(departmentShiftTypes)
    .where(
      and(
        eq(departmentShiftTypes.departmentCode, departmentCode),
        eq(departmentShiftTypes.shiftTypeId, shiftTypeId),
      ),
    )
    .limit(1);
  return frame?.id;
}

/** 指定枠が資格要件を持つか、および枠 ID を取得する。 */
async function findFrameQualificationRequirement(
  db: Database,
  departmentCode: string,
  shiftTypeId: string,
): Promise<{
  frameId: string;
  certificationTiers: Array<{ certificationId: string; tierRank: number }>;
  isRequired: boolean;
}> {
  const frameId = await findFrameId(db, departmentCode, shiftTypeId);

  if (!frameId) {
    throw new HTTPException(400, { message: '部門で利用できないシフト種別が含まれています' });
  }

  const certificationTiers = await db
    .select({
      certificationId: certificationRequirements.certificationId,
      tierRank: certificationRequirements.tierRank,
    })
    .from(certificationRequirements)
    .where(eq(certificationRequirements.departmentShiftTypeId, frameId))
    .orderBy(
      asc(certificationRequirements.tierRank),
      asc(certificationRequirements.certificationId),
    );

  return { frameId, certificationTiers, isRequired: certificationTiers.length > 0 };
}

/**
 * 資格要件が有効な枠の編集候補を取得する。
 * ACTIVE の資格保有者に加え、候補外でも既に割り当て済みの Instructor を含める。
 */
async function selectCandidatesForQualifiedFrame(
  db: Database,
  candidateIds: string[],
  assignedInstructorIds: string[],
  departmentCode: string,
) {
  if (candidateIds.length === 0) {
    return [];
  }

  return db
    .select({
      id: instructors.id,
      lastName: instructors.lastName,
      firstName: instructors.firstName,
      lastNameKana: instructors.lastNameKana,
      firstNameKana: instructors.firstNameKana,
      status: instructors.status,
      certificationId: certifications.id,
      certShortName: certifications.shortName,
    })
    .from(instructors)
    .leftJoin(instructorCertifications, eq(instructorCertifications.instructorId, instructors.id))
    .leftJoin(
      certifications,
      and(
        eq(certifications.id, instructorCertifications.certificationId),
        eq(certifications.departmentCode, departmentCode),
        eq(certifications.isActive, true),
      ),
    )
    .where(
      and(
        inArray(instructors.id, candidateIds),
        or(eq(instructors.status, 'ACTIVE'), inArray(instructors.id, assignedInstructorIds)),
      ),
    )
    .orderBy(asc(instructors.lastName), asc(instructors.firstName));
}

/** 候補行の資格が勤務種別の要件に含まれる場合だけ、表示用の資格情報へ変換する。 */
function toRelevantCertification(
  certificationId: string | null,
  shortName: string | null,
  tierRankByCertificationId: Map<string, number>,
): { shortName: string; tierRank: number } | undefined {
  if (!certificationId || !shortName) {
    return undefined;
  }
  const tierRank = tierRankByCertificationId.get(certificationId);
  return tierRank === undefined ? undefined : { shortName, tierRank };
}

/** 資格要件に該当する割り当てごとに、最上位の資格ランクを対応付ける。 */
function indexBestCertificationTier(
  rows: Array<{ shiftId: string; instructorId: string; tierRank: number }>,
): Map<string, number> {
  const tierRankByAssignment = new Map<string, number>();
  for (const row of rows) {
    const key = `${row.shiftId}:${row.instructorId}`;
    const current = tierRankByAssignment.get(key);
    if (current === undefined || row.tierRank < current) {
      tierRankByAssignment.set(key, row.tierRank);
    }
  }
  return tierRankByAssignment;
}

/** シフトの絞り込み条件に一致する、資格要件を満たす割り当ての資格ランクを取得する。 */
async function loadCertificationTierRows(
  db: Database,
  condition: SQL<unknown> | undefined,
): Promise<Array<{ shiftId: string; instructorId: string; tierRank: number }>> {
  return db
    .select({
      shiftId: shiftAssignments.shiftId,
      instructorId: shiftAssignments.instructorId,
      tierRank: certificationRequirements.tierRank,
    })
    .from(shiftAssignments)
    .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
    .innerJoin(
      departmentShiftTypes,
      and(
        eq(departmentShiftTypes.departmentCode, shifts.departmentCode),
        eq(departmentShiftTypes.shiftTypeId, shifts.shiftTypeId),
      ),
    )
    .innerJoin(
      certificationRequirements,
      eq(certificationRequirements.departmentShiftTypeId, departmentShiftTypes.id),
    )
    .innerJoin(
      instructorCertifications,
      and(
        eq(instructorCertifications.instructorId, shiftAssignments.instructorId),
        eq(instructorCertifications.certificationId, certificationRequirements.certificationId),
      ),
    )
    .where(condition);
}

type RankedAssignedInstructor = {
  id: string;
  displayName: string;
  displayNameKana: string | null;
  tierRank: number | undefined;
};

/** 担当者を資格ランクの昇順、同ランクと資格なしはかな順で並べる。 */
function sortAssignedInstructors(assigned: RankedAssignedInstructor[]): void {
  assigned.sort(
    (left, right) =>
      (left.tierRank ?? Number.POSITIVE_INFINITY) - (right.tierRank ?? Number.POSITIVE_INFINITY) ||
      (left.displayNameKana ?? left.displayName).localeCompare(
        right.displayNameKana ?? right.displayName,
        'ja-JP',
      ),
  );
}

/** 公開済みの枠だけに限定する条件。 */
function publishedStatusCondition(): SQL {
  return eq(shifts.status, 'PUBLISHED');
}

/** 閲覧系は全ロール共通で公開済みかつ配置のある枠だけに限定する。 */
function publishedShiftVisibility(db: Database): SQL | undefined {
  return and(
    publishedStatusCondition(),
    exists(
      db
        .select({ id: shiftAssignments.id })
        .from(shiftAssignments)
        .where(eq(shiftAssignments.shiftId, shifts.id)),
    ),
  );
}

/** `yyyy-MM` 形式の月から、UTC の月初・月末（両端を含む）を求める。入力は検証済みであること。 */
function monthRange(month: string): { from: Date; to: Date } {
  const [yearStr, monthStr] = month.split('-');
  const year = Number(yearStr);
  const monthNumber = Number(monthStr);
  return {
    from: new Date(Date.UTC(year, monthNumber - 1, 1)),
    to: new Date(Date.UTC(year, monthNumber, 0)),
  };
}

/** 月の検証と期間の計算を行う。 */
function calendarRange(month: string | undefined) {
  if (!(month && monthStringSchema.safeParse(month).success)) {
    throw new HTTPException(400, { message: 'month は YYYY-MM 形式で指定してください' });
  }
  return monthRange(month);
}

/**
 * 枠・割り当て・資格ランクに同一の条件 `where` を適用し、シフトを表示ビュー用に整形する
 * （最大4クエリ・N+1 なし）。枠が空なら後続のクエリは発行しない。
 * 割り当ては shiftId の inArray ではなく、枠本体と同じ条件で shifts へ innerJoin して絞り込む
 * （バインドパラメータ数を件数に依存させないため）。
 *
 * @param orderAssignmentsByName - true なら割り当てを SQL で姓・名順に取得する。
 * 資格ランク・かな順が同順位のとき、安定ソートでこの順序が残る
 */
async function loadShiftViewWhere(
  db: Database,
  where: SQL | undefined,
  orderAssignmentsByName: boolean,
): Promise<ShiftViewItem[]> {
  const shiftRows = await db
    .select({
      id: shifts.id,
      date: shifts.date,
      description: shifts.description,
      status: shifts.status,
      revision: shifts.revision,
      requiredCount: shifts.requiredCount,
      departmentCode: shifts.departmentCode,
      shiftTypeId: shiftTypes.id,
      shiftTypeName: shiftTypes.name,
    })
    .from(shifts)
    .innerJoin(shiftTypes, eq(shiftTypes.id, shifts.shiftTypeId))
    .leftJoin(
      departmentShiftTypes,
      and(
        eq(departmentShiftTypes.departmentCode, shifts.departmentCode),
        eq(departmentShiftTypes.shiftTypeId, shifts.shiftTypeId),
      ),
    )
    .where(where)
    .orderBy(...shiftViewOrder);

  if (shiftRows.length === 0) {
    return [];
  }

  const assignQuery = db
    .select({
      shiftId: shiftAssignments.shiftId,
      instructorId: instructors.id,
      lastName: instructors.lastName,
      firstName: instructors.firstName,
      lastNameKana: instructors.lastNameKana,
      firstNameKana: instructors.firstNameKana,
    })
    .from(shiftAssignments)
    .innerJoin(instructors, eq(instructors.id, shiftAssignments.instructorId))
    .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
    .where(where);

  // 枠の資格要件と保有資格が一致する担当者だけを集計し、各担当者の最上位ランクを取得する。
  // 要件外資格しか持たない担当者は結果に含めず、後段で資格なしとしてかな順に並べる。
  const [assignRows, certificationTierRows] = await Promise.all([
    orderAssignmentsByName
      ? assignQuery.orderBy(asc(instructors.lastName), asc(instructors.firstName))
      : assignQuery,
    loadCertificationTierRows(db, where),
  ]);

  const tierRankByAssignment = indexBestCertificationTier(certificationTierRows);

  // shiftId → 資格順に並べた割り当て済み Instructor（表示名付き）のマップを構築する。
  const assignedByShift = new Map<string, RankedAssignedInstructor[]>();
  for (const row of assignRows) {
    const list = assignedByShift.get(row.shiftId) ?? [];
    list.push({
      id: row.instructorId,
      displayName: formatName(row.lastName, row.firstName),
      displayNameKana: formatNameKana(row.lastNameKana, row.firstNameKana),
      tierRank: tierRankByAssignment.get(`${row.shiftId}:${row.instructorId}`),
    });
    assignedByShift.set(row.shiftId, list);
  }

  for (const assigned of assignedByShift.values()) sortAssignedInstructors(assigned);

  return shiftRows.map((s) => {
    const code = departmentCodeSchema.parse(s.departmentCode);
    return {
      id: s.id,
      date: formatDate(s.date),
      description: s.description,
      status: s.status,
      revision: s.revision,
      requiredCount: s.requiredCount,
      department: {
        name: DEPARTMENT_LABELS[code],
        code,
      },
      shiftType: { id: s.shiftTypeId, name: s.shiftTypeName },
      assignedInstructors: (assignedByShift.get(s.id) ?? []).map(({ id, displayName }) => ({
        id,
        displayName,
      })),
    };
  });
}

/**
 * 指定期間 [from, to]（両端含む）のシフトを表示ビュー用に整形する。
 * カレンダービュー（月次）が使う読み取りロジック。
 */
function loadShiftView(
  db: Database,
  from: Date,
  to: Date,
  visibility: SQL | undefined,
): Promise<ShiftViewItem[]> {
  return loadShiftViewWhere(
    db,
    and(gte(shifts.date, from), lte(shifts.date, to), visibility),
    false,
  );
}

/** 公開済みの勤務枠。備考や下書きの管理情報など、閲覧用の通知に含めない項目は持たない。 */
export type PublishedShift = Pick<
  ShiftViewItem,
  'date' | 'department' | 'shiftType' | 'assignedInstructors'
>;

/** 表示ビューから、閲覧用の通知に含める項目だけを取り出す。 */
function toPublishedShift({
  date,
  department,
  shiftType,
  assignedInstructors,
}: ShiftViewItem): PublishedShift {
  return { date, department, shiftType, assignedInstructors };
}

/**
 * 指定期間の公開済みで担当者がいる勤務枠を取得する（サーバー専用）。
 * 閲覧範囲は Web の閲覧画面と同じく、ロールを問わない。
 *
 * @param db - Drizzle の DB クライアント
 * @param from - 開始日（YYYY-MM-DD、この日を含む）
 * @param to - 終了日（YYYY-MM-DD、この日を含む）
 * @returns 日付、部門（スキー、スノーボード）、部門内の種別表示順、種別名・ID の順の勤務枠。
 * 担当者は資格順・かな順
 */
export async function loadPublishedSchedule(
  db: Database,
  from: string,
  to: string,
): Promise<PublishedShift[]> {
  const items = await loadShiftView(
    db,
    parseDate(from),
    parseDate(to),
    publishedShiftVisibility(db),
  );
  return items.map(toPublishedShift);
}

/** 直近の勤務日を決めるのに使う、本人の勤務枠の件数 */
const UPCOMING_SLOT_LIMIT = 3;

/**
 * 本人が担当する公開済みの勤務枠を表示順に3枠まで選び、その日付を取得する（サーバー専用）。
 * 閲覧範囲は Web の閲覧画面と同じく、ロールを問わない。未来側の期限は設けない。
 *
 * @param db - Drizzle の DB クライアント
 * @param instructorId - 本人のインストラクター ID
 * @param from - 開始日（YYYY-MM-DD、この日を含む）
 * @returns 重複のない日付（YYYY-MM-DD）の昇順。同じ日に複数枠があれば3日より少なくなる
 */
export async function loadUpcomingWorkingDates(
  db: Database,
  instructorId: string,
  from: string,
): Promise<string[]> {
  // 日付の重複を除くのは3枠に制限した後にする（4枠目以降の日を繰り上げない）
  const rows = await db
    .select({ date: shifts.date })
    .from(shifts)
    .innerJoin(shiftAssignments, eq(shiftAssignments.shiftId, shifts.id))
    .innerJoin(shiftTypes, eq(shiftTypes.id, shifts.shiftTypeId))
    .leftJoin(
      departmentShiftTypes,
      and(
        eq(departmentShiftTypes.departmentCode, shifts.departmentCode),
        eq(departmentShiftTypes.shiftTypeId, shifts.shiftTypeId),
      ),
    )
    .where(
      and(
        eq(shiftAssignments.instructorId, instructorId),
        gte(shifts.date, parseDate(from)),
        publishedShiftVisibility(db),
      ),
    )
    .orderBy(...shiftViewOrder)
    .limit(UPCOMING_SLOT_LIMIT);
  return [...new Set(rows.map((row) => formatDate(row.date)))];
}

/**
 * 指定した日付だけの、公開済みで担当者がいる勤務枠を取得する（サーバー専用）。
 * 閲覧範囲は Web の閲覧画面と同じく、ロールを問わない。
 *
 * @param db - Drizzle の DB クライアント
 * @param dates - 対象日（YYYY-MM-DD）。D1 のバインド上限に収まる件数で指定する
 * @returns `loadPublishedSchedule` と同じ並び順の勤務枠。対象日がなければ空配列
 */
export async function loadPublishedScheduleByDates(
  db: Database,
  dates: string[],
): Promise<PublishedShift[]> {
  const items = await loadShiftViewByDates(
    db,
    dates.map(parseDate),
    undefined,
    publishedShiftVisibility(db),
  );
  return items.map(toPublishedShift);
}

/**
 * 指定された日付群のシフトを表示ビュー用に整形する。
 * アジェンダでは先に稼働日だけをページングし、その日付群に属する Shift 詳細だけを取得する。
 */
async function loadShiftViewByDates(
  db: Database,
  dates: Date[],
  departmentCode: string | undefined,
  visibility: SQL | undefined,
): Promise<ShiftViewItem[]> {
  if (dates.length === 0) {
    return [];
  }

  return loadShiftViewWhere(
    db,
    and(
      inArray(shifts.date, dates),
      visibility,
      departmentCode ? eq(shifts.departmentCode, departmentCode) : undefined,
    ),
    true,
  );
}

/** アジェンダの `limit` クエリを過大取得にならない範囲へ丸める */
function parseAgendaLimit(value: string | undefined): number {
  if (!value) {
    return 14;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return 14;
  }
  return Math.min(parsed, 60);
}

/** 一覧の `limit` クエリを過大取得にならない範囲へ丸める（既定100・上限200） */
function parseListLimit(value: string | undefined): number {
  const DEFAULT_LIMIT = 100;
  const MAX_LIMIT = 200;
  if (!value) {
    return DEFAULT_LIMIT;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return DEFAULT_LIMIT;
  }
  return Math.min(parsed, MAX_LIMIT);
}

/** 日付文字列が YYYY-MM-DD 形式か判定する（実在日は問わない）。 */
function isDateString(value: string): boolean {
  return dateStringSchema.safeParse(value).success;
}

/** 日付文字列が YYYY-MM-DD 形式で、かつ暦に実在するか判定する。 */
function isExistingDateString(value: string): boolean {
  return isDateString(value) && isValidCalendarDate(value);
}

/** 自動割当の候補が持つ可用性申告の提出状態。 */
type AvailabilityStatus = 'SUBMITTED' | 'NOT_SUBMITTED' | 'NOT_LINKED';

/**
 * 候補の可用性申告の提出状態を判定する。
 * ユーザー未連携は申告の有無に関係なく NOT_LINKED を優先する。
 */
function availabilityStatusOf(
  linkedUserId: string | null,
  instructorId: string,
  submittedInstructorIds: ReadonlySet<string>,
): AvailabilityStatus {
  if (!linkedUserId) {
    return 'NOT_LINKED';
  }
  return submittedInstructorIds.has(instructorId) ? 'SUBMITTED' : 'NOT_SUBMITTED';
}

/**
 * 自動割当コンテキストのクエリを検証する。
 * 部門の欠落・空文字や期間の不正は従来の文言で先に拒否し、
 * 期間が有効で部門コードだけが不正な場合は共通の部門エラーにする。
 */
function parseAutoAssignQuery(input: {
  departmentCode: string | undefined;
  from: string | undefined;
  to: string | undefined;
}): { departmentCode: DepartmentCode; from: string; to: string } {
  const { from, to } = input;
  if (
    !input.departmentCode ||
    !from ||
    !to ||
    !isExistingDateString(from) ||
    !isExistingDateString(to) ||
    from > to
  ) {
    throw new HTTPException(400, {
      message: 'departmentCode, from, to を正しい期間で指定してください',
    });
  }
  return {
    departmentCode: parseDepartmentCode(input.departmentCode),
    from,
    to,
  };
}

/** 自動割当の候補（ACTIVE かつ部門の有効資格を持つ Instructor）を資格単位の行で取得する。 */
function selectAutoAssignCandidateRows(db: Database, departmentCode: DepartmentCode) {
  return db
    .select({
      id: instructors.id,
      lastName: instructors.lastName,
      firstName: instructors.firstName,
      certificationId: certifications.id,
      linkedUserId: users.id,
    })
    .from(instructors)
    .innerJoin(instructorCertifications, eq(instructorCertifications.instructorId, instructors.id))
    .innerJoin(certifications, eq(certifications.id, instructorCertifications.certificationId))
    .leftJoin(users, eq(users.instructorId, instructors.id))
    .where(
      and(
        eq(instructors.status, 'ACTIVE'),
        eq(certifications.departmentCode, departmentCode),
        eq(certifications.isActive, true),
      ),
    )
    .orderBy(asc(instructors.lastName), asc(instructors.firstName), asc(instructors.id));
}

/** 自動割当の対象部門の枠と、その資格要件を行単位で取得する。 */
function selectAutoAssignFrameRows(db: Database, departmentCode: DepartmentCode) {
  return db
    .select({
      frameId: departmentShiftTypes.id,
      shiftTypeId: departmentShiftTypes.shiftTypeId,
      certificationId: certificationRequirements.certificationId,
      tierRank: certificationRequirements.tierRank,
      shortName: certifications.shortName,
    })
    .from(departmentShiftTypes)
    .leftJoin(
      certificationRequirements,
      eq(certificationRequirements.departmentShiftTypeId, departmentShiftTypes.id),
    )
    .leftJoin(certifications, eq(certifications.id, certificationRequirements.certificationId))
    .where(eq(departmentShiftTypes.departmentCode, departmentCode))
    .orderBy(asc(departmentShiftTypes.sortOrder), asc(certificationRequirements.tierRank));
}

/** 候補の行を Instructor 単位にまとめ、保有資格 ID を集約する。 */
function groupAutoAssignCandidates(
  rows: Awaited<ReturnType<typeof selectAutoAssignCandidateRows>>,
) {
  const instructorById = new Map<
    string,
    {
      id: string;
      displayName: string;
      certificationIds: string[];
      linkedUserId: string | null;
    }
  >();
  for (const row of rows) {
    const instructor = instructorById.get(row.id);
    if (instructor) {
      instructor.certificationIds.push(row.certificationId);
    } else {
      instructorById.set(row.id, {
        id: row.id,
        displayName: formatName(row.lastName, row.firstName),
        certificationIds: [row.certificationId],
        linkedUserId: row.linkedUserId,
      });
    }
  }
  return instructorById;
}

/** 枠の行を枠単位にまとめ、資格要件（優先段）を集約する。 */
function groupAutoAssignFrames(rows: Awaited<ReturnType<typeof selectAutoAssignFrameRows>>) {
  const framesById = new Map<
    string,
    {
      shiftTypeId: string;
      certificationTiers: {
        certificationId: string;
        tierRank: number;
        shortName: string;
      }[];
    }
  >();
  for (const row of rows) {
    const frame = framesById.get(row.frameId) ?? {
      shiftTypeId: row.shiftTypeId,
      certificationTiers: [],
    };
    if (row.certificationId !== null && row.tierRank !== null && row.shortName !== null) {
      frame.certificationTiers.push({
        certificationId: row.certificationId,
        tierRank: row.tierRank,
        shortName: row.shortName,
      });
    }
    framesById.set(row.frameId, frame);
  }
  return framesById;
}

/** 保存済み割当を (日付, 部門, 種別) 単位にまとめ、日付昇順で返す。 */
function groupExistingAssignments(
  rows: Array<{
    date: Date;
    departmentCode: string;
    shiftTypeId: string;
    instructorId: string;
  }>,
) {
  const assignmentsByShift = new Map<
    string,
    {
      date: string;
      departmentCode: string;
      shiftTypeId: string;
      instructorIds: string[];
    }
  >();
  for (const row of rows) {
    const date = formatDate(row.date);
    const key = `${date}:${row.departmentCode}:${row.shiftTypeId}`;
    const assignment = assignmentsByShift.get(key) ?? {
      date,
      departmentCode: row.departmentCode,
      shiftTypeId: row.shiftTypeId,
      instructorIds: [],
    };
    assignment.instructorIds.push(row.instructorId);
    assignmentsByShift.set(key, assignment);
  }
  return [...assignmentsByShift.values()].sort((left, right) =>
    left.date.localeCompare(right.date),
  );
}

/** 自動割当ソルバーに渡すコンテキストを取得して整形する。 */
async function loadAutoAssignContext(
  db: Database,
  input: { departmentCode: DepartmentCode; from: string; to: string },
) {
  const { departmentCode, from, to } = input;
  const targetFrom = parseDate(from);
  const targetTo = parseDate(to);

  const [candidateRows, frameRows] = await Promise.all([
    selectAutoAssignCandidateRows(db, departmentCode),
    selectAutoAssignFrameRows(db, departmentCode),
  ]);
  const instructorById = groupAutoAssignCandidates(candidateRows);
  const framesById = groupAutoAssignFrames(frameRows);
  const candidateIds = [...instructorById.keys()];
  const seasonRange = seasonRangeForDate(from);

  // 申告・有資格 ID・既存割当・公開枠は互いに独立なので並列に取得する。
  // 公開枠は候補・枠に依存せず、期間中の全部門を返す。
  const [availabilityRows, frames, assignmentRows, publishedSlots, slotRows, workDayRows] =
    await Promise.all([
      selectInChunks(candidateIds, (chunk) =>
        db
          .select({
            instructorId: instructorAvailabilities.instructorId,
            date: instructorAvailabilities.date,
            type: instructorAvailabilities.type,
            note: instructorAvailabilities.note,
          })
          .from(instructorAvailabilities)
          .where(
            and(
              inArray(instructorAvailabilities.instructorId, chunk),
              gte(instructorAvailabilities.date, targetFrom),
              lte(instructorAvailabilities.date, targetTo),
            ),
          ),
      ),
      Promise.all(
        [...framesById.entries()].map(async ([frameId, frame]) => ({
          ...frame,
          // #191 の共有クエリを使い、枠の資格を満たす ACTIVE 候補を一貫して求める。
          eligibleInstructorIds: await selectInstructorIdsWithFrameCertification(db, frameId),
        })),
      ),
      selectInChunks(candidateIds, (chunk) =>
        db
          .select({
            date: shifts.date,
            departmentCode: shifts.departmentCode,
            shiftTypeId: shifts.shiftTypeId,
            instructorId: shiftAssignments.instructorId,
          })
          .from(shiftAssignments)
          .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
          .where(
            and(
              inArray(shiftAssignments.instructorId, chunk),
              gte(shifts.date, parseDate(seasonRange.from)),
              lte(shifts.date, parseDate(seasonRange.to)),
            ),
          ),
      ),
      db
        .select({
          date: shifts.date,
          departmentCode: shifts.departmentCode,
          shiftTypeId: shifts.shiftTypeId,
        })
        .from(shifts)
        .where(
          and(
            eq(shifts.status, 'PUBLISHED'),
            gte(shifts.date, targetFrom),
            lte(shifts.date, targetTo),
          ),
        ),
      selectDepartmentSeasonSlots(db, departmentCode, seasonRange),
      selectDepartmentSeasonWorkDays(db, departmentCode, seasonRange),
    ]);
  const submittedInstructorIds = new Set(availabilityRows.map((row) => row.instructorId));

  return {
    publishedSlots: publishedSlots.map((slot) => ({
      ...slot,
      date: formatDate(slot.date),
    })),
    departmentCode,
    period: { from, to },
    instructors: [...instructorById.values()].map((instructor) => ({
      id: instructor.id,
      displayName: instructor.displayName,
      certificationIds: instructor.certificationIds,
      availabilityStatus: availabilityStatusOf(
        instructor.linkedUserId,
        instructor.id,
        submittedInstructorIds,
      ),
    })),
    frames,
    availabilities: availabilityRows.map((row) => ({
      instructorId: row.instructorId,
      date: formatDate(row.date),
      type: row.type,
      note: row.note,
    })),
    existingAssignments: groupExistingAssignments(assignmentRows),
    requiredSlots: slotRows
      .filter((row) => (row.requiredCount ?? 0) > 0)
      .map((row) => ({ date: formatDate(row.date), shiftTypeId: row.shiftTypeId })),
    staffedSlots: slotRows
      .filter((row) => row.assignedCount > 0)
      .map((row) => ({ date: formatDate(row.date), shiftTypeId: row.shiftTypeId })),
    departmentWorkDays: workDayRows.map((row) => ({
      instructorId: row.instructorId,
      date: formatDate(row.date),
    })),
  };
}

/**
 * 連勤の確認に使う、部門のシーズン内の勤務日を取得する。公開状態は問わず、
 * 自動割当の候補に入らない人も含める。同じ日の複数枠は1件にまとめる。
 */
function selectDepartmentSeasonWorkDays(
  db: Database,
  departmentCode: DepartmentCode,
  season: { from: string; to: string },
) {
  return db
    .selectDistinct({ instructorId: shiftAssignments.instructorId, date: shifts.date })
    .from(shiftAssignments)
    .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
    .where(
      and(
        eq(shifts.departmentCode, departmentCode),
        gte(shifts.date, parseDate(season.from)),
        lte(shifts.date, parseDate(season.to)),
      ),
    );
}

/**
 * 稼働日の判定に使う、部門のシーズン内の枠を取得する。公開状態は問わず、
 * 配置数は自動割当の候補に入らない人も含めて数える。
 */
function selectDepartmentSeasonSlots(
  db: Database,
  departmentCode: DepartmentCode,
  season: { from: string; to: string },
) {
  return db
    .select({
      date: shifts.date,
      shiftTypeId: shifts.shiftTypeId,
      requiredCount: shifts.requiredCount,
      assignedCount: count(shiftAssignments.id),
    })
    .from(shifts)
    .leftJoin(shiftAssignments, eq(shiftAssignments.shiftId, shifts.id))
    .where(
      and(
        eq(shifts.departmentCode, departmentCode),
        gte(shifts.date, parseDate(season.from)),
        lte(shifts.date, parseDate(season.to)),
      ),
    )
    .groupBy(shifts.id);
}

/** 割当編集のクエリを検証する。必須項目は従来どおりまとめて確認する。 */
function parseAssignmentEditorQuery(input: {
  date: string | undefined;
  departmentCode: string | undefined;
  shiftTypeId: string | undefined;
}): { dateStr: string; departmentCode: DepartmentCode; shiftTypeId: string } {
  const { date: dateStr, shiftTypeId } = input;
  if (!(dateStr && input.departmentCode && shiftTypeId)) {
    throw new HTTPException(400, {
      message: 'date, departmentCode, shiftTypeId は必須です',
    });
  }
  const departmentCode = parseDepartmentCode(input.departmentCode);
  if (!isDateString(dateStr)) {
    throw new HTTPException(400, {
      message: '日付は YYYY-MM-DD 形式で指定してください',
    });
  }
  return { dateStr, departmentCode, shiftTypeId };
}

/** 資格要件のない枠の編集候補として、部門の有効資格を持つ ACTIVE の Instructor を取得する。 */
function selectCandidatesForDepartment(db: Database, departmentCode: DepartmentCode) {
  return db
    .select({
      id: instructors.id,
      lastName: instructors.lastName,
      firstName: instructors.firstName,
      lastNameKana: instructors.lastNameKana,
      firstNameKana: instructors.firstNameKana,
      status: instructors.status,
      certificationId: certifications.id,
      certShortName: certifications.shortName,
    })
    .from(instructors)
    .innerJoin(instructorCertifications, eq(instructorCertifications.instructorId, instructors.id))
    .innerJoin(certifications, eq(certifications.id, instructorCertifications.certificationId))
    .where(
      and(
        eq(instructors.status, 'ACTIVE'),
        eq(certifications.departmentCode, departmentCode),
        eq(certifications.isActive, true),
      ),
    )
    .orderBy(asc(instructors.lastName), asc(instructors.firstName));
}

/** 競合先として扱う同日の別 Shift 情報。 */
type ConflictShift = {
  id: string;
  departmentCode: string;
  shiftTypeName: string;
};

/**
 * 同日の別 Shift とその割当を取得し、Instructor ごとの最初の競合先を返す。
 * 別 Shift がなければ割当は取得しない。
 */
async function loadConflictByInstructor(
  db: Database,
  date: Date,
  existingShiftId: string | undefined,
): Promise<Map<string, ConflictShift>> {
  // 編集モードでは対象 Shift 自身を競合から除く
  const sameDayOtherShifts = existingShiftId
    ? and(eq(shifts.date, date), ne(shifts.id, existingShiftId))
    : eq(shifts.date, date);

  const otherShiftRows = await db
    .select({
      id: shifts.id,
      departmentCode: shifts.departmentCode,
      shiftTypeName: shiftTypes.name,
    })
    .from(shifts)
    .innerJoin(shiftTypes, eq(shiftTypes.id, shifts.shiftTypeId))
    .where(sameDayOtherShifts);

  const conflictByInstructor = new Map<string, ConflictShift>();
  if (otherShiftRows.length === 0) {
    return conflictByInstructor;
  }

  // inArray ではなく同日条件で shifts へ innerJoin し、バインド件数の上限を気にせず済ませる
  const otherAssignRows = await db
    .select({
      shiftId: shiftAssignments.shiftId,
      instructorId: shiftAssignments.instructorId,
    })
    .from(shiftAssignments)
    .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
    .where(sameDayOtherShifts);

  const shiftById = new Map(otherShiftRows.map((s) => [s.id, s]));
  for (const row of otherAssignRows) {
    if (!conflictByInstructor.has(row.instructorId)) {
      const shift = shiftById.get(row.shiftId);
      if (shift) {
        conflictByInstructor.set(row.instructorId, shift);
      }
    }
  }
  return conflictByInstructor;
}

/** 割当編集フォームの集約データを取得して整形する。 */
async function loadAssignmentEditor(
  db: Database,
  input: {
    dateStr: string;
    departmentCode: DepartmentCode;
    shiftTypeId: string;
  },
) {
  const { dateStr, departmentCode, shiftTypeId } = input;
  const date = parseDate(dateStr);

  // 既存 Shift と枠の資格要件は互いに独立
  const [existingShift, frameRequirement] = await Promise.all([
    db
      .select()
      .from(shifts)
      .where(
        and(
          eq(shifts.date, date),
          eq(shifts.departmentCode, departmentCode),
          eq(shifts.shiftTypeId, shiftTypeId),
        ),
      )
      .limit(1)
      .then(([shift]) => shift),
    findFrameQualificationRequirement(db, departmentCode, shiftTypeId),
  ]);
  const mode: 'create' | 'edit' = existingShift ? 'edit' : 'create';

  const assignedInstructorIdsPromise = existingShift
    ? db
        .select({ instructorId: shiftAssignments.instructorId })
        .from(shiftAssignments)
        .where(eq(shiftAssignments.shiftId, existingShift.id))
        .then((rows) => rows.map((row) => row.instructorId))
    : Promise.resolve<string[]>([]);
  const qualifiedCandidateIdsPromise = frameRequirement.isRequired
    ? selectInstructorIdsWithFrameCertification(db, frameRequirement.frameId)
    : Promise.resolve<string[]>([]);
  // 資格要件がある枠では #191 の共有クエリを利用し、既存割り当ては候補外でも
  // 再保存・解除できるよう結果に残す。要件がない枠は従来どおり部門資格で絞る。
  const candidateRowsPromise = frameRequirement.isRequired
    ? Promise.all([assignedInstructorIdsPromise, qualifiedCandidateIdsPromise]).then(
        ([assigned, qualified]) =>
          selectCandidatesForQualifiedFrame(
            db,
            [...new Set([...qualified, ...assigned])],
            assigned,
            departmentCode,
          ),
      )
    : selectCandidatesForDepartment(db, departmentCode);

  const [assignedInstructorIds, qualifiedCandidateIds, candidateRows, conflictByInstructor] =
    await Promise.all([
      assignedInstructorIdsPromise,
      qualifiedCandidateIdsPromise,
      candidateRowsPromise,
      loadConflictByInstructor(db, date, existingShift?.id),
    ]);
  const qualifiedCandidateSet = new Set(qualifiedCandidateIds);
  const assignedSet = new Set(assignedInstructorIds);

  // Instructor ごとに候補をグルーピングし、この勤務種別の要件に該当する資格だけをまとめる。
  const tierRankByCertificationId = new Map(
    frameRequirement.certificationTiers.map((tier) => [tier.certificationId, tier.tierRank]),
  );
  const candidateMap = new Map<
    string,
    {
      id: string;
      displayName: string;
      displayNameKana: string | null;
      status: string;
      certifications: Array<{ shortName: string; tierRank: number }>;
    }
  >();
  for (const row of candidateRows) {
    const existing = candidateMap.get(row.id);
    const relevantCertification = toRelevantCertification(
      row.certificationId,
      row.certShortName,
      tierRankByCertificationId,
    );
    if (existing) {
      if (relevantCertification) {
        existing.certifications.push(relevantCertification);
      }
    } else {
      candidateMap.set(row.id, {
        id: row.id,
        displayName: formatName(row.lastName, row.firstName),
        displayNameKana: formatNameKana(row.lastNameKana, row.firstNameKana),
        status: row.status,
        certifications: relevantCertification ? [relevantCertification] : [],
      });
    }
  }

  // 対象月（dateStr の年月）を除いた保存済みシーズン勤務日数を Instructor 別に数える。
  // 対象月分はステージ中の未保存編集を含めてクライアント側でライブ計算し、この値と合算する。
  const seasonRange = seasonRangeForDate(dateStr);
  const workloadRows = await selectInChunks([...candidateMap.keys()], (chunk) =>
    db
      .select({
        instructorId: shiftAssignments.instructorId,
        date: shifts.date,
      })
      .from(shiftAssignments)
      .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
      .where(
        and(
          inArray(shiftAssignments.instructorId, chunk),
          gte(shifts.date, parseDate(seasonRange.from)),
          lte(shifts.date, parseDate(seasonRange.to)),
        ),
      ),
  );
  const targetMonth = dateStr.slice(0, 7);
  const outsideMonthDatesByInstructor = new Map<string, Set<string>>();
  for (const row of workloadRows) {
    const workDate = formatDate(row.date);
    if (workDate.slice(0, 7) === targetMonth) {
      continue;
    }
    addToSetMap(outsideMonthDatesByInstructor, row.instructorId, workDate);
  }

  // 候補の最終形と競合一覧を、候補順に一度の走査で組み立てる。
  const conflicts: Array<{
    instructorId: string;
    instructorName: string;
    conflictingShift: {
      id: string;
      departmentName: string;
      shiftTypeName: string;
    };
  }> = [];
  const availableInstructors = [...candidateMap.values()].map((cand) => {
    const isAssigned = assignedSet.has(cand.id);
    const conflictShift = conflictByInstructor.get(cand.id);
    if (conflictShift) {
      conflicts.push({
        instructorId: cand.id,
        instructorName: cand.displayName,
        conflictingShift: {
          id: conflictShift.id,
          departmentName:
            DEPARTMENT_LABELS[departmentCodeSchema.parse(conflictShift.departmentCode)],
          shiftTypeName: conflictShift.shiftTypeName,
        },
      });
    }
    return {
      id: cand.id,
      displayName: cand.displayName,
      displayNameKana: cand.displayNameKana,
      status: cand.status,
      certifications: cand.certifications.sort(
        (left, right) =>
          left.tierRank - right.tierRank || left.shortName.localeCompare(right.shortName, 'ja-JP'),
      ),
      isAssigned,
      hasConflict: conflictShift !== undefined,
      hasQualificationWarning:
        frameRequirement.isRequired && isAssigned && !qualifiedCandidateSet.has(cand.id),
      seasonWorkDaysOutsideMonth: outsideMonthDatesByInstructor.get(cand.id)?.size ?? 0,
    };
  });

  return {
    mode,
    shift: existingShift
      ? {
          id: existingShift.id,
          date: formatDate(existingShift.date),
          departmentCode: existingShift.departmentCode,
          shiftTypeId: existingShift.shiftTypeId,
          description: existingShift.description,
          status: existingShift.status,
          revision: existingShift.revision,
          assignedInstructorIds,
        }
      : null,
    availableInstructors,
    conflicts,
  };
}

/**
 * Shift + ShiftAssignment の Hono ルート。
 * Shift 本体と複数割り当ての作成/更新は `db.batch` で原子的に行う。
 * 重複枠は DB ユニーク制約（date × 部門 × 種別）で弾き、UNIQUE 違反は 409 に変換する。
 * レスポンスは生データ + HTTP ステータス。書き込み系は MANAGER 以上を要求する。
 */
export const shiftsRoute = new Hono<{
  Bindings: Env;
  Variables: AuthVariables;
}>()
  /** 自動割当ソルバーが必要とする候補・資格・可用性・既存割当を集約して返す。 */
  .get('/auto-assign-context', requireAuth, requireRole('MANAGER'), async (c) => {
    const input = parseAutoAssignQuery({
      departmentCode: c.req.query('departmentCode'),
      from: c.req.query('from'),
      to: c.req.query('to'),
    });
    return c.json(await loadAutoAssignContext(createDb(c.env.DB), input));
  })
  /**
   * シフト作成フォームの集約データを返す（1リクエスト・N+1 なし）。
   */
  .get('/creation-context', requireAuth, async (c) => {
    const departmentCode = parseDepartmentCode(c.req.query('departmentCode'));
    const db = createDb(c.env.DB);

    const [shiftTypeRows, activeCountRows] = await Promise.all([
      db
        .select({ id: shiftTypes.id, name: shiftTypes.name })
        .from(departmentShiftTypes)
        .innerJoin(shiftTypes, eq(shiftTypes.id, departmentShiftTypes.shiftTypeId))
        .where(
          and(
            eq(departmentShiftTypes.departmentCode, departmentCode),
            eq(shiftTypes.isActive, true),
          ),
        )
        .orderBy(asc(departmentShiftTypes.sortOrder)),
      db.select({ value: count() }).from(instructors).where(eq(instructors.status, 'ACTIVE')),
    ]);

    const activeInstructorsCount = activeCountRows[0]?.value ?? 0;

    return c.json({
      shiftTypes: shiftTypeRows,
      stats: {
        activeInstructorsCount,
        totalShiftTypes: shiftTypeRows.length,
      },
    });
  })
  /**
   * 1人分の月外勤務日: 表示月を含むシーズン内・全部門・全種別の保存済み勤務日のうち、
   * 対象月以外を重複除去・昇順で返す。連勤・連続勤務週数・シーズン勤務日数の月またぎ分に使う。MANAGER 以上。
   */
  .get('/instructor-workload', requireAuth, requireRole('MANAGER'), async (c) => {
    const parsed = instructorWorkloadQuerySchema.safeParse({
      instructorId: c.req.query('instructorId'),
      month: c.req.query('month'),
    });
    if (!parsed.success) {
      throw new HTTPException(400, {
        message: 'instructorId と month（YYYY-MM）は必須です',
      });
    }
    const { instructorId, month } = parsed.data;
    const seasonRange = seasonRangeForDate(`${month}-01`);

    const db = createDb(c.env.DB);
    const rows = await db
      .select({ date: shifts.date })
      .from(shiftAssignments)
      .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
      .where(
        and(
          eq(shiftAssignments.instructorId, instructorId),
          gte(shifts.date, parseDate(seasonRange.from)),
          lte(shifts.date, parseDate(seasonRange.to)),
        ),
      );

    // 同日に複数枠へ入っていても1日として数えるため Set で重複除去し、対象月を除く
    const dates = new Set<string>();
    for (const row of rows) {
      const date = formatDate(row.date);
      if (date.slice(0, 7) !== month) {
        dates.add(date);
      }
    }

    return c.json({ seasonRange, workDatesOutsideMonth: Array.from(dates).sort() });
  })
  /**
   * シフト編集フォームの集約データを返す（1リクエスト・N+1 なし）。
   * (date, departmentCode, shiftTypeId) から既存 Shift を引いて create/edit を判定し、
   * 対象部門の割り当て候補 Instructor（資格フィルタ済み・割り当て/競合状態付き）を返す。
   */
  .get('/assignment-editor', requireAuth, requireRole('MANAGER'), async (c) => {
    const input = parseAssignmentEditorQuery({
      date: c.req.query('date'),
      departmentCode: c.req.query('departmentCode'),
      shiftTypeId: c.req.query('shiftTypeId'),
    });
    return c.json(await loadAssignmentEditor(createDb(c.env.DB), input));
  })
  /**
   * アジェンダビュー: 起点日から未来/過去方向へ、Shift が 1 件以上ある稼働日だけを返す。
   * 休校日は日付行自体を返さず、各稼働日の Shift は部門 × シフト種別でまとめて返す。
   * 全ロール共通で、公開済みかつ配置のある枠だけを対象とし、稼働日もその枠がある日に限る。
   */
  .get('/agenda', requireAuth, readRateLimit(), async (c) => {
    const cursor = c.req.query('cursor');
    const directionQuery = c.req.query('direction') ?? 'future';
    const departmentCodeQuery = c.req.query('departmentCode');

    if (!(cursor && isDateString(cursor))) {
      throw new HTTPException(400, {
        message: 'cursor は YYYY-MM-DD 形式で指定してください',
      });
    }
    const directionResult = shiftAgendaDirectionSchema.safeParse(directionQuery);
    if (!directionResult.success) {
      throw new HTTPException(400, {
        message: 'direction は future または past を指定してください',
      });
    }
    const departmentCode = departmentCodeQuery
      ? parseDepartmentCode(departmentCodeQuery)
      : undefined;

    const direction = directionResult.data;
    const limit = parseAgendaLimit(c.req.query('limit'));
    const db = createDb(c.env.DB);
    const cursorDate = parseDate(cursor);
    const dateConditions = [
      publishedShiftVisibility(db),
      direction === 'future' ? gte(shifts.date, cursorDate) : lt(shifts.date, cursorDate),
    ];
    if (departmentCode) {
      dateConditions.push(eq(shifts.departmentCode, departmentCode));
    }

    const dateRows = await db
      .select({ date: shifts.date })
      .from(shifts)
      .where(and(...dateConditions))
      .groupBy(shifts.date)
      .orderBy(direction === 'future' ? asc(shifts.date) : desc(shifts.date))
      .limit(limit);

    const pageDates =
      direction === 'future'
        ? dateRows.map((row) => row.date)
        : dateRows.map((row) => row.date).reverse();
    const shiftsView = await loadShiftViewByDates(
      db,
      pageDates,
      departmentCode,
      publishedShiftVisibility(db),
    );
    const days = groupShiftsByWorkingDay(shiftsView);
    const firstDay = days[0];
    const lastDay = days.at(-1);

    return c.json({
      days,
      pageInfo: {
        direction,
        limit,
        nextCursor: lastDay ? addDays(lastDay.date, 1) : null,
        previousCursor: firstDay ? firstDay.date : null,
      },
    });
  })
  /**
   * 月次カレンダー: `month`（YYYY-MM）の当月シフトとサマリを1リクエストで返す。
   * データと集計を同梱する。MEMBER 以上。
   * 全ロール共通で、公開済みかつ配置のある枠だけを対象とする（サマリもその枠を集計する）。
   */
  .get('/calendar', requireAuth, async (c) => {
    const { from, to } = calendarRange(c.req.query('month'));
    const db = createDb(c.env.DB);

    const shiftsView = await loadShiftView(db, from, to, publishedShiftVisibility(db));
    return c.json({
      shifts: shiftsView,
      summary: summarizeShifts(shiftsView, {
        from: formatDate(from),
        to: formatDate(to),
      }),
    });
  })
  /** 割り当て画面専用。下書き・0名の枠を含む全件を返す。MANAGER 以上。 */
  .get('/assignment-calendar', requireAuth, requireRole('MANAGER'), async (c) => {
    const { from, to } = calendarRange(c.req.query('month'));
    const db = createDb(c.env.DB);
    const shiftsView = await loadShiftView(db, from, to, undefined);
    return c.json({
      shifts: shiftsView,
      summary: summarizeShifts(shiftsView, { from: formatDate(from), to: formatDate(to) }),
    });
  })
  /**
   * 必要人数一覧: `month`（YYYY-MM）の当月に保存された必要人数を全部門分返す。MANAGER 以上。
   * 行がない枠は未設定であり、返却に含めない。
   */
  .get('/requirements', requireAuth, requireRole('MANAGER'), async (c) => {
    const { from, to } = calendarRange(c.req.query('month'));

    const db = createDb(c.env.DB);
    const rows = await db
      .select({
        date: shifts.date,
        departmentCode: shifts.departmentCode,
        shiftTypeId: shifts.shiftTypeId,
        requiredCount: shifts.requiredCount,
      })
      .from(shifts)
      .where(
        and(gte(shifts.date, from), lte(shifts.date, to), sql`${shifts.requiredCount} IS NOT NULL`),
      )
      .orderBy(asc(shifts.date));

    return c.json(rows.map((row) => ({ ...row, date: formatDate(row.date) })));
  })
  /**
   * 出勤状況ビュー: `dates`（カンマ区切り・YYYY-MM-DD、1〜7件）で指定した日群の
   * 全出勤者（部門・シフト種別・表示名付き）を返す。MEMBER 以上。
   * 全ロール共通で、公開済みかつ配置のある枠だけを対象とする。
   * 休校日（シフトが0件の日）は要素を持たないだけで、400 にはしない。
   * ダッシュボードの「今日・明日の出勤状況」「同じ日に勤務する同僚一覧」で共有する。
   */
  .get('/attendance', requireAuth, readRateLimit(), async (c) => {
    const datesQuery = c.req.query('dates');
    if (!datesQuery) {
      throw new HTTPException(400, { message: 'dates を指定してください' });
    }

    const dateStrings = datesQuery.split(',');
    if (dateStrings.length < 1 || dateStrings.length > 7) {
      throw new HTTPException(400, { message: 'dates は1〜7件で指定してください' });
    }
    if (dateStrings.some((d) => !isExistingDateString(d))) {
      throw new HTTPException(400, { message: 'dates は YYYY-MM-DD 形式で指定してください' });
    }

    const departmentCodeQuery = c.req.query('departmentCode');
    const departmentCode = departmentCodeQuery
      ? parseDepartmentCode(departmentCodeQuery)
      : undefined;

    const db = createDb(c.env.DB);
    const dates = dateStrings.map((d) => parseDate(d));
    const shiftsView = await loadShiftViewByDates(
      db,
      dates,
      departmentCode,
      publishedShiftVisibility(db),
    );
    return c.json(shiftsView);
  })
  /**
   * シフト一覧を返す。全ロール共通で、公開済みかつ配置のある枠だけを対象とする。
   * `dateFrom`/`dateTo`（YYYY-MM-DD）で期間を、`instructorId` で
   * その Instructor が割り当てられたシフトのみに絞り込める。
   * `limit` で返却件数の上限を指定できる（既定100・上限200）。期間・件数のどちらも
   * 無指定のまま全件返却してしまわないよう、`limit` には常に既定値が入る。
   * 部門・シフト種別名を JOIN で同梱し、割り当て済み Instructor ID を付与する（N+1 なし）。
   */
  .get('/', requireAuth, async (c) => {
    const db = createDb(c.env.DB);
    const dateFrom = c.req.query('dateFrom');
    const dateTo = c.req.query('dateTo');
    const instructorId = c.req.query('instructorId');
    const limit = parseListLimit(c.req.query('limit'));

    const conditions = [publishedShiftVisibility(db)];
    if (dateFrom && isDateString(dateFrom)) {
      conditions.push(gte(shifts.date, parseDate(dateFrom)));
    }
    if (dateTo && isDateString(dateTo)) {
      conditions.push(lte(shifts.date, parseDate(dateTo)));
    }
    if (instructorId) {
      // 割り当て済み Shift ID を全件取得して inArray するのではなく、
      // EXISTS サブクエリで「この Shift に対する当該 Instructor の割り当てがあるか」を判定する
      conditions.push(
        exists(
          db
            .select({ shiftId: shiftAssignments.shiftId })
            .from(shiftAssignments)
            .where(
              and(
                eq(shiftAssignments.shiftId, shifts.id),
                eq(shiftAssignments.instructorId, instructorId),
              ),
            ),
        ),
      );
    }

    const baseQuery = db
      .select({
        id: shifts.id,
        date: shifts.date,
        departmentCode: shifts.departmentCode,
        shiftTypeId: shifts.shiftTypeId,
        description: shifts.description,
        status: shifts.status,
        revision: shifts.revision,
        requiredCount: shifts.requiredCount,
        createdAt: shifts.createdAt,
        updatedAt: shifts.updatedAt,
        shiftTypeName: shiftTypes.name,
      })
      .from(shifts)
      .innerJoin(shiftTypes, eq(shiftTypes.id, shifts.shiftTypeId));

    // date だけだと同日中の順序が不定になるため、id を第2ソートキーにして
    // ページ境界（limit による切り捨て位置）を決定的にする
    const shiftRows = await baseQuery
      .where(and(...conditions))
      .orderBy(asc(shifts.date), asc(shifts.id))
      .limit(limit);

    // 割り当ては期間条件で再絞り込みするのではなく、返却ページに含まれる shiftId だけを
    // 対象にする（limit で絞ったのに割り当て取得だけ期間内全件になってしまうのを防ぐ）。
    // shiftRows は limit で有界なので inArray で安全だが、D1 のバインドパラメータ上限
    // （100個）を超えないよう chunkArray でチャンク分割して問い合わせる。
    const shiftIds = shiftRows.map((s) => s.id);
    const assignRows = await selectInChunks(shiftIds, (chunk) =>
      db
        .select({
          shiftId: shiftAssignments.shiftId,
          instructorId: shiftAssignments.instructorId,
        })
        .from(shiftAssignments)
        .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
        // 枠と割当は別クエリで読むため、間に公開取り消しが入っても下書きの割当を返さないよう、
        // 公開状態だけをここで再評価する。各割当行自体が割当の存在を保証するので EXISTS は不要。
        .where(and(inArray(shiftAssignments.shiftId, chunk), publishedStatusCondition())),
    );

    const assignedByShift = new Map<string, string[]>();
    for (const row of assignRows) {
      const list = assignedByShift.get(row.shiftId);
      if (list) {
        list.push(row.instructorId);
      } else {
        assignedByShift.set(row.shiftId, [row.instructorId]);
      }
    }

    return c.json(
      shiftRows.map((s) => ({
        ...s,
        departmentName: DEPARTMENT_LABELS[departmentCodeSchema.parse(s.departmentCode)],
        assignedInstructorIds: assignedByShift.get(s.id) ?? [],
      })),
    );
  })
  /**
   * ダッシュボード「今シーズン」セクション向けの集計を返す（Issue #203）。
   * ログイン User にリンクされた Instructor の [前シーズン開始, 今シーズン終了] 範囲の
   * 勤務実績を1クエリで取得し、`buildSeasonStats` でサマリー・月別推移・
   * 部門別/シフト種別別内訳にまとめる。User が Instructor 未連携なら 403。
   */
  .get('/me/season-stats', requireAuth, async (c) => {
    const db = createDb(c.env.DB);
    const { userId } = c.get('user');

    const instructorId = await resolveInstructorId(db, userId);

    const today = scheduleToday();
    const currentSeasonRange = seasonRangeForDate(today);
    const previousSeasonRange = seasonRangeForDate(
      // 前シーズンは基準日を1年前にずらして同じ関数で求める（境界が9/1・8/31でうるう年の影響を受けないため安全）
      `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`,
    );

    const rows = await db
      .select({
        date: shifts.date,
        departmentCode: shifts.departmentCode,
        shiftTypeId: shifts.shiftTypeId,
        shiftTypeName: shiftTypes.name,
      })
      .from(shiftAssignments)
      .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
      .innerJoin(shiftTypes, eq(shiftTypes.id, shifts.shiftTypeId))
      .where(
        and(
          eq(shiftAssignments.instructorId, instructorId),
          eq(shifts.status, 'PUBLISHED'),
          gte(shifts.date, parseDate(previousSeasonRange.from)),
          lte(shifts.date, parseDate(currentSeasonRange.to)),
        ),
      )
      .orderBy(asc(shifts.date));

    const stats = buildSeasonStats(
      rows.map((row) => ({
        date: formatDate(row.date),
        departmentCode: row.departmentCode,
        shiftTypeId: row.shiftTypeId,
        shiftTypeName: row.shiftTypeName,
      })),
      today,
    );

    return c.json(stats);
  })
  /** 指定した保存済みの枠を原子的に公開・公開取り消しする（MANAGER以上）。 */
  .put(
    '/publication',
    requireAuth,
    requireRole('MANAGER'),
    jsonBody(publishShiftsSchema),
    async (c) => {
      const input = c.req.valid('json');
      validateWritableMonth(input.month);
      if (
        new Set(input.dates.map((item) => item.date)).size !== input.dates.length ||
        input.dates.some(
          (item) => !isValidCalendarDate(item.date) || !item.date.startsWith(`${input.month}-`),
        )
      ) {
        throw new HTTPException(400, {
          message: '対象日は重複のない対象月内の実在日を指定してください',
        });
      }
      const db = createDb(c.env.DB);
      if (!(await findFrameId(db, input.departmentCode, input.shiftTypeId))) {
        throw new HTTPException(400, { message: '部門で利用できないシフト種別です' });
      }
      const savedRows = await db
        .select()
        .from(shifts)
        .where(
          and(
            eq(shifts.departmentCode, input.departmentCode),
            eq(shifts.shiftTypeId, input.shiftTypeId),
            inArray(
              shifts.date,
              input.dates.map((item) => parseDate(item.date)),
            ),
          ),
        );
      const savedByDate = new Map(savedRows.map((row) => [formatDate(row.date), row]));
      const operations: BatchItem<'sqlite'>[] = [];
      const publishing: PublishingShift[] = [];
      const replacesStatuses = input.dates.some((item) => item.status !== undefined);
      let changedCount = 0;
      const unpublishing: string[] = [];
      for (const item of input.dates) {
        const saved = savedByDate.get(item.date);
        checkShiftRevision(saved, item.expectedRevision, item.expectedShiftId);
        const status = item.status ?? input.status;
        // 実際に状態が変わる枠か。未保存の DRAFT は変更なし、未保存の PUBLISHED は変更ありとみなす。
        const changesStatus = saved ? saved.status !== status : status === 'PUBLISHED';
        // 状態をまとめて揃える操作では変更不要の枠も検証し、途中の競合による範囲のずれを防ぐ。
        // ただし件数には含めない。
        if (!replacesStatuses && !changesStatus) continue;
        if (changesStatus) changedCount++;
        const guard = guardShiftWrite(
          db,
          {
            date: parseDate(item.date),
            departmentCode: input.departmentCode,
            shiftTypeId: input.shiftTypeId,
          },
          saved,
        );
        operations.push(
          guard.operation,
          db.update(shifts).set({ status }).where(eq(shifts.id, guard.id)),
        );
        // 通知は保存済みの下書きを公開する場合だけ。新規の空枠には担当者がいない。
        if (saved?.status === 'DRAFT' && status === 'PUBLISHED') {
          // 上の guard が成功した枠の更新世代は、確認した世代の次になる
          publishing.push({ id: saved.id, revision: saved.revision + 1 });
        }
        // 公開済みから下書きへの実変更があれば、既存の公開通知を最終状態に揃える
        if (saved?.status === 'PUBLISHED' && status === 'DRAFT') {
          unpublishing.push(saved.id);
        }
        if (status === 'DRAFT') {
          // 公開解除後に何も残らない枠だけ削除する。必要人数0は明示した計画なので残す。
          operations.push(
            db
              .delete(shifts)
              .where(
                and(
                  eq(shifts.id, guard.id),
                  sql`${shifts.requiredCount} IS NULL`,
                  sql`${shifts.description} IS NULL`,
                  sql`NOT EXISTS (SELECT 1 FROM shift_assignments WHERE shift_id = ${guard.id})`,
                ),
              ),
          );
        }
      }
      // 公開・公開解除と通知の更新を同じ batch で確定し、片方だけが残らないようにする
      operations.push(
        ...(await buildShiftPublicationNotificationStatements(db, {
          departmentCode: input.departmentCode,
          month: input.month,
          publishing,
          unpublishing,
        })),
      );
      try {
        await runBatch(db, operations);
      } catch (error) {
        rethrowShiftWriteError(error);
      }
      return c.json({ changedCount });
    },
  )
  /**
   * 月内の配置・備考・必要人数・公開状態の差分を、通知とともに原子的に保存する。
   * 公開状態を指定しない公開済みの枠は備考だけ更新できる。何も残らない下書きだけ削除する。
   */
  .put(
    '/assignments',
    requireAuth,
    requireRole('MANAGER'),
    jsonBody(upsertMonthlyAssignmentsSchema),
    async (c) => {
      const input = c.req.valid('json');
      validateWritableMonth(input.month);
      const db = createDb(c.env.DB);

      // 全セル・必要人数の日付が実在する暦日で、かつ対象月内にあることを検証
      for (const item of [...input.cells, ...input.requirements, ...input.publications]) {
        if (!isValidCalendarDate(item.date)) {
          throw new HTTPException(400, {
            message: `セルの日付 ${item.date} は実在しない日付です`,
          });
        }
        if (!item.date.startsWith(`${input.month}-`)) {
          throw new HTTPException(400, {
            message: `セルの日付 ${item.date} は対象月 ${input.month} の範囲外です`,
          });
        }
      }

      // 同じ配列内の重複は DB を読む前に拒否する。別配列の同じ枠は統合して保存する。
      const cellsByKey = new Map(
        input.cells.map((cell) => [`${cell.date}:${cell.shiftTypeId}`, cell]),
      );
      const requirementsByKey = new Map(
        input.requirements.map((item) => [`${item.date}:${item.shiftTypeId}`, item]),
      );
      const publicationsByKey = new Map(
        input.publications.map((item) => [`${item.date}:${item.shiftTypeId}`, item]),
      );
      if (
        cellsByKey.size !== input.cells.length ||
        requirementsByKey.size !== input.requirements.length ||
        publicationsByKey.size !== input.publications.length
      ) {
        throw new HTTPException(400, { message: '同じ枠が重複しています' });
      }

      if (
        input.cells.length === 0 &&
        input.requirements.length === 0 &&
        input.publications.length === 0
      ) {
        return c.json({ upsertedCount: 0, deletedCount: 0 });
      }

      // 利用可否の検証対象は cells・requirements・publications の和集合
      const shiftTypeIds = [
        ...new Set([
          ...input.cells.map((cell) => cell.shiftTypeId),
          ...input.requirements.map((requirement) => requirement.shiftTypeId),
          ...input.publications.map((publication) => publication.shiftTypeId),
        ]),
      ];
      const availableRows = await db
        .select({ shiftTypeId: departmentShiftTypes.shiftTypeId, frameId: departmentShiftTypes.id })
        .from(departmentShiftTypes)
        .where(
          and(
            eq(departmentShiftTypes.departmentCode, input.departmentCode),
            inArray(departmentShiftTypes.shiftTypeId, shiftTypeIds),
          ),
        );
      if (availableRows.length !== shiftTypeIds.length) {
        throw new HTTPException(400, { message: '部門で利用できないシフト種別が含まれています' });
      }
      const frameIdByShiftTypeId = new Map(
        availableRows.map((row) => [row.shiftTypeId, row.frameId]),
      );

      // 対象月×部門の既存 Shift を1クエリで引き、(date × shiftTypeId) → id にマップする
      const { from: monthFrom, to: monthTo } = monthRange(input.month);

      const existingRows = await db
        .select()
        .from(shifts)
        .where(
          and(
            eq(shifts.departmentCode, input.departmentCode),
            gte(shifts.date, monthFrom),
            lte(shifts.date, monthTo),
          ),
        );

      const savedByKey = new Map(
        existingRows.map((row) => [`${formatDate(row.date)}:${row.shiftTypeId}`, row]),
      );

      // 既存ペアとの差分だけを資格要件の対象にする。これにより資格設定より前の
      // 割り当ては再保存・解除できる一方、新規に追加する無資格者だけを拒否できる。
      const existingAssignmentRows = await selectInChunks(
        existingRows.map((row) => row.id),
        (chunk) =>
          db
            .select({
              shiftId: shiftAssignments.shiftId,
              instructorId: shiftAssignments.instructorId,
            })
            .from(shiftAssignments)
            .where(inArray(shiftAssignments.shiftId, chunk)),
      );
      const existingInstructorIdsByShiftId = new Map<string, Set<string>>();
      for (const row of existingAssignmentRows) {
        addToSetMap(existingInstructorIdsByShiftId, row.shiftId, row.instructorId);
      }

      // 公開済みの配置差分は、新規割り当ての検証より先に競合として扱う。
      // 公開状態を指定した枠は、保存後の状態が明示されているため対象にしない。
      const keys = new Set([
        ...cellsByKey.keys(),
        ...requirementsByKey.keys(),
        ...publicationsByKey.keys(),
      ]);
      for (const key of keys) {
        const saved = savedByKey.get(key);
        const cell = cellsByKey.get(key);
        const requirement = requirementsByKey.get(key);
        if (saved?.status !== 'PUBLISHED' || publicationsByKey.has(key)) continue;
        checkShiftRevision(saved, cell?.expectedRevision, cell?.expectedShiftId);
        checkShiftRevision(saved, requirement?.expectedRevision, requirement?.expectedShiftId);
        const savedIds = existingInstructorIdsByShiftId.get(saved.id) ?? new Set<string>();
        const requestedIds = cell ? new Set(cell.instructorIds) : savedIds;
        if (
          requestedIds.size !== savedIds.size ||
          [...requestedIds].some((id) => !savedIds.has(id)) ||
          (requirement && requirement.requiredCount !== saved.requiredCount)
        ) {
          throw new HTTPException(409, {
            message: `${formatDate(saved.date)} は公開済みです。公開を取り消してから編集してください`,
          });
        }
      }

      // 全セルで参照される Instructor が実在するかを1クエリで検証
      const uniqueInstructorIds = [...new Set(input.cells.flatMap((cell) => cell.instructorIds))];
      if (!(await allInstructorsExist(db, uniqueInstructorIds))) {
        throw new HTTPException(400, {
          message: 'One or more instructors do not exist',
        });
      }

      const requiredFrameRows = await db
        .select({ frameId: certificationRequirements.departmentShiftTypeId })
        .from(certificationRequirements)
        .where(
          inArray(certificationRequirements.departmentShiftTypeId, [
            ...new Set(availableRows.map((row) => row.frameId)),
          ]),
        );
      const requiredFrameIds = new Set(requiredFrameRows.map((row) => row.frameId));
      const qualifiedInstructorIdsByFrameId = new Map(
        await Promise.all(
          [...requiredFrameIds].map(async (frameId): Promise<[string, Set<string>]> => [
            frameId,
            new Set(
              await selectInstructorIdsWithFrameCertification(db, frameId, { activeOnly: false }),
            ),
          ]),
        ),
      );

      for (const cell of input.cells) {
        const frameId = frameIdByShiftTypeId.get(cell.shiftTypeId);
        if (!frameId || !requiredFrameIds.has(frameId)) {
          continue;
        }
        const existingId = savedByKey.get(`${cell.date}:${cell.shiftTypeId}`)?.id;
        const existingInstructorIds = existingId
          ? (existingInstructorIdsByShiftId.get(existingId) ?? new Set<string>())
          : new Set<string>();
        const qualifiedInstructorIds =
          qualifiedInstructorIdsByFrameId.get(frameId) ?? new Set<string>();
        const hasUnqualifiedNewAssignment = [...new Set(cell.instructorIds)].some(
          (instructorId) =>
            !existingInstructorIds.has(instructorId) && !qualifiedInstructorIds.has(instructorId),
        );
        if (hasUnqualifiedNewAssignment) {
          throw new HTTPException(400, {
            message: '資格要件を満たさない新規割り当てが含まれています',
          });
        }
      }

      let upsertedCount = 0;
      let deletedCount = 0;

      // 全セル分の操作を1つの db.batch にまとめ、途中失敗時に部分コミットが残らないようにする。
      // D1 の batch API は全ステートメントが単一トランザクションで実行される。
      const batchOps: BatchItem<'sqlite'>[] = [];

      // 公開通知の組み立てに使う、今回の保存で通知に影響する枠
      const publishing: PublishingShift[] = [];
      const unpublishing: string[] = [];
      const finalSlots: FinalShiftSlot[] = [];

      for (const key of keys) {
        const cell = cellsByKey.get(key);
        const requirement = requirementsByKey.get(key);
        const publication = publicationsByKey.get(key);
        const item = cell ?? requirement ?? publication;
        if (!item) continue;
        const saved = savedByKey.get(key);
        for (const expected of [cell, requirement, publication]) {
          checkShiftRevision(saved, expected?.expectedRevision, expected?.expectedShiftId);
        }
        const savedIds = existingInstructorIdsByShiftId.get(saved?.id ?? '') ?? new Set<string>();
        const uniqueIds = cell ? [...new Set(cell.instructorIds)] : [...savedIds];
        const description = cell ? cell.description?.trim() || null : (saved?.description ?? null);
        const requiredCount = requirement
          ? requirement.requiredCount
          : (saved?.requiredCount ?? null);
        const savedStatus = saved?.status ?? 'DRAFT';
        const status = publication?.status ?? savedStatus;
        const instructorsChanged =
          uniqueIds.length !== savedIds.size || uniqueIds.some((id) => !savedIds.has(id));
        // 備考は通知の対象にしないため、配置と必要人数の変更だけを区別する
        const assignmentChanged =
          instructorsChanged || requiredCount !== (saved?.requiredCount ?? null);
        // 公開を維持し、内容も変わらない公開済みの枠は書き込まない
        if (
          savedStatus === 'PUBLISHED' &&
          status === 'PUBLISHED' &&
          !assignmentChanged &&
          description === (saved?.description ?? null)
        ) {
          continue;
        }

        const guard = guardShiftWrite(
          db,
          {
            date: parseDate(item.date),
            departmentCode: input.departmentCode,
            shiftTypeId: item.shiftTypeId,
          },
          saved,
        );
        batchOps.push(guard.operation);
        // 公開する枠は、配置0名・備考と必要人数なしでも行を残す
        if (
          status === 'DRAFT' &&
          uniqueIds.length === 0 &&
          !description &&
          requiredCount === null
        ) {
          batchOps.push(db.delete(shifts).where(eq(shifts.id, guard.id)));
          if (saved) deletedCount++;
        } else {
          batchOps.push(
            db
              .update(shifts)
              .set({ description, requiredCount, status })
              .where(eq(shifts.id, guard.id)),
          );
          // 公開済みの枠は、担当者が変わらなければ割り当ての行を作り直さない
          if (cell && (savedStatus === 'DRAFT' || instructorsChanged)) {
            batchOps.push(
              db.delete(shiftAssignments).where(eq(shiftAssignments.shiftId, guard.id)),
              ...uniqueIds.map((instructorId) =>
                db.insert(shiftAssignments).values({ shiftId: guard.id, instructorId }),
              ),
            );
          }
          upsertedCount++;
        }

        // 公開を維持した内容変更は、通知上は取り消しと再公開の両方として扱う
        const republishes =
          savedStatus === 'PUBLISHED' && status === 'PUBLISHED' && assignmentChanged;
        if (status === 'PUBLISHED' && (savedStatus === 'DRAFT' || republishes)) {
          // guard が成功した枠の更新世代は、既存枠なら確認した世代の次、新規枠は初期値になる
          publishing.push({ id: guard.id, revision: saved ? saved.revision + 1 : 0 });
          finalSlots.push({
            id: guard.id,
            date: item.date,
            shiftTypeId: item.shiftTypeId,
            instructorIds: uniqueIds,
          });
        }
        if (savedStatus === 'PUBLISHED' && (status === 'DRAFT' || republishes)) {
          unpublishing.push(guard.id);
        }
      }

      // 通知は枠・配置の更新の後ろに並べ、同じ batch で確定する
      batchOps.push(
        ...(await buildShiftPublicationNotificationStatements(db, {
          departmentCode: input.departmentCode,
          month: input.month,
          publishing,
          unpublishing,
          finalSlots,
        })),
      );

      try {
        await runBatch(db, batchOps);
      } catch (err) {
        rethrowShiftWriteError(err);
      }

      return c.json({ upsertedCount, deletedCount });
    },
  );
