import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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

/**
 * 部門と期間を指定して、インストラクターごとの回答状況を取得する（MANAGER 以上）。
 * 公開や申告で変わる値のため、表示のたびに取り直す。
 */
export function useAvailabilityStatus(departmentCode: DepartmentCode, from: string, to: string) {
  return useQuery({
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
    staleTime: 0,
  });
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
