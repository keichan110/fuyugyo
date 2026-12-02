import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';

import { useMe } from '@/features/auth/queries';
import type { DepartmentCode } from '@/features/departments/schema';
import { client } from '@/lib/rpc';

import {
  availabilityListResponseSchema,
  availabilityListSchema,
  availabilityStatusResponseSchema,
  type Availability,
  type UpdateMyAvailabilitiesInput,
} from './schema';
import { mergeStatusResponses, splitStatusRange } from './status-range';

const apiErrorSchema = z.object({ message: z.string().optional() });

/** 本人の可用性申告クエリキー。認証主体・月単位でキャッシュする。 */
export const MY_AVAILABILITIES_QUERY_KEY = ['availabilities', 'me'] as const;
/** 管理者向け可用性一覧クエリキー。 */
export const AVAILABILITIES_QUERY_KEY = ['availabilities'] as const;

/** 本人の勤務可否クエリキーを認証主体 userId と対象月で隔離して組み立てる。 */
export const myAvailabilitiesQueryKey = (userId: string, month: string) =>
  [...MY_AVAILABILITIES_QUERY_KEY, userId, month] as const;

/** 指定期間の全インストラクターの可用性を取得する（MANAGER 以上）。 */
export function useAvailabilities(from: string, to: string) {
  return useQuery<Availability[]>({
    queryKey: [...AVAILABILITIES_QUERY_KEY, from, to],
    queryFn: async () => {
      const res = await client.api.availabilities.$get({ query: { from, to } });
      if (!res.ok) {
        const body = apiErrorSchema.safeParse(await res.json());
        throw new Error(
          body.success
            ? (body.data.message ?? '勤務可否の取得に失敗しました')
            : '勤務可否の取得に失敗しました',
        );
      }
      return availabilityListSchema.parse(await res.json());
    },
    enabled: !!from && !!to,
  });
}

/** 回答状況を同時に取得する区間の最大数。長い期間でも API へ一斉にリクエストしない。 */
const STATUS_CONCURRENCY = 3;

/** 1区間（API の上限日数以内）の回答状況クエリの定義。区間ごとにキャッシュする。 */
function statusChunkQuery(departmentCode: DepartmentCode, from: string, to: string) {
  return {
    queryKey: [...AVAILABILITIES_QUERY_KEY, 'status', departmentCode, from, to],
    queryFn: async () => {
      const res = await client.api.availabilities.status.$get({
        query: { departmentCode, from, to },
      });
      if (!res.ok) {
        const body = apiErrorSchema.safeParse(await res.json());
        throw new Error(
          body.success
            ? (body.data.message ?? '回答状況の取得に失敗しました')
            : '回答状況の取得に失敗しました',
        );
      }
      return availabilityStatusResponseSchema.parse(await res.json());
    },
    // 公開や申告で変わる値のため、表示のたびに取り直す
    staleTime: 0,
  };
}

/**
 * 部門と期間を指定して、インストラクターごとの回答状況を取得する（MANAGER 以上）。
 * API の上限日数を超える期間は、重ならない区間に分けて取得し、1つの結果に合算する。
 * 区間は同時に {@link STATUS_CONCURRENCY} 件までしか取得しない。
 * @param departmentCode - 集計する部門
 * @param from - 集計の開始日（YYYY-MM-DD）。空文字なら取得しない
 * @param to - 集計の終了日（YYYY-MM-DD）。空文字なら取得しない
 */
export function useAvailabilityStatus(departmentCode: DepartmentCode, from: string, to: string) {
  const queryClient = useQueryClient();
  const ranges = from && to ? splitStatusRange(from, to) : [];
  const queries = ranges.map((range, index) => {
    const query = statusChunkQuery(departmentCode, range.from, range.to);
    // 直前の区間のうち、まだ結果が出ていない（取得中・待機中）ものが上限未満のときだけ取得する
    const inFlight = ranges.slice(0, index).filter((previous) => {
      const state = queryClient.getQueryState(
        statusChunkQuery(departmentCode, previous.from, previous.to).queryKey,
      );
      return state === undefined || state.status === 'pending';
    }).length;
    return { ...query, enabled: inFlight < STATUS_CONCURRENCY };
  });
  const results = useQueries({ queries });

  const failed = results.find((result) => result.isError);
  const loaded = results.length > 0 && results.every((result) => result.data !== undefined);
  const responses = results.flatMap((result) => (result.data ? [result.data] : []));
  return {
    data: loaded ? mergeStatusResponses(responses, to) : undefined,
    isPending: !failed && !loaded,
    isError: failed !== undefined,
    error: failed?.error ?? null,
    isFetching: results.some((result) => result.isFetching),
    /** 失敗した区間（まだ取得していない区間を含む）を取り直す。 */
    refetch: () =>
      Promise.all(results.filter((result) => !result.data).map((result) => result.refetch())),
  };
}

/** 指定月の本人申告と編集不能な割当日を取得する。 */
export function useMyAvailabilities(month: string, enabled = true) {
  const userId = useMe().data?.id;
  const from = `${month}-01`;
  const nextMonth = new Date(`${from}T00:00:00.000Z`);
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  nextMonth.setUTCDate(0);
  const to = nextMonth.toISOString().slice(0, 10);

  return useQuery({
    queryKey: myAvailabilitiesQueryKey(userId ?? '', month),
    queryFn: async () => {
      const res = await client.api.availabilities.me.$get({ query: { from, to } });
      if (!res.ok) {
        const body = apiErrorSchema.safeParse(await res.json());
        throw new Error(
          body.success
            ? (body.data.message ?? '勤務可否の取得に失敗しました')
            : '勤務可否の取得に失敗しました',
        );
      }
      return availabilityListResponseSchema.parse(await res.json());
    },
    enabled: enabled && !!userId,
  });
}

/** 本人の月内ステージ済み差分を保存する。 */
export function useUpdateMyAvailabilities() {
  const queryClient = useQueryClient();
  return useMutation<{ updatedCount: number }, Error, UpdateMyAvailabilitiesInput>({
    mutationFn: async (input) => {
      const res = await client.api.availabilities.me.$put({ json: input });
      if (!res.ok) {
        const body = apiErrorSchema.safeParse(await res.json());
        throw new Error(
          body.success
            ? (body.data.message ?? '勤務可否の保存に失敗しました')
            : '勤務可否の保存に失敗しました',
        );
      }
      return z.object({ updatedCount: z.number() }).parse(await res.json());
    },
    onSuccess: () => {
      // 共通プレフィックスで userId・月を含む本人可用性キャッシュも無効化する
      void queryClient.invalidateQueries({ queryKey: MY_AVAILABILITIES_QUERY_KEY });
    },
  });
}
