import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useMe } from '@/features/auth/queries';
import type { DepartmentCode } from '@/features/departments/schema';
import { throwApiError } from '@/lib/api-error';
import { client } from '@/lib/rpc';

import {
  availabilityRequestResponseSchema,
  deleteAvailabilityRequestResponseSchema,
  myAvailabilityRequestsResponseSchema,
  type SaveAvailabilityRequestInput,
} from './schema';

/** 回答依頼のクエリキーの共通プレフィックス。 */
export const AVAILABILITY_REQUESTS_QUERY_KEY = ['availability-requests'] as const;

/** 部門の回答依頼を取得する（MANAGER 以上）。未設定なら request は null。 */
export function useAvailabilityRequest(departmentCode: DepartmentCode) {
  return useQuery({
    queryKey: [...AVAILABILITY_REQUESTS_QUERY_KEY, departmentCode],
    queryFn: async () => {
      const res = await client.api['availability-requests'].$get({ query: { departmentCode } });
      if (!res.ok) await throwApiError(res, '回答依頼の取得に失敗しました');
      return availabilityRequestResponseSchema.parse(await res.json());
    },
  });
}

/** 本人向けの回答依頼のクエリキーを認証主体 userId で隔離して組み立てる。 */
export const myAvailabilityRequestsQueryKey = (userId: string) =>
  [...AVAILABILITY_REQUESTS_QUERY_KEY, 'me', userId] as const;

/**
 * 本人が対象の部門の回答依頼を部門コード順に取得する（ロール不問）。
 * 設定は管理者が随時変えるため、再入場やフォーカス復帰のたびに取り直す。
 */
export function useMyAvailabilityRequests() {
  const userId = useMe().data?.id;
  return useQuery({
    queryKey: myAvailabilityRequestsQueryKey(userId ?? ''),
    queryFn: async () => {
      const res = await client.api['availability-requests'].me.$get();
      if (!res.ok) await throwApiError(res, '回答依頼の取得に失敗しました');
      return myAvailabilityRequestsResponseSchema.parse(await res.json());
    },
    enabled: !!userId,
    staleTime: 0,
  });
}

/** 部門の回答依頼を設定（上書き）する。 */
export function useSaveAvailabilityRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: SaveAvailabilityRequestInput) => {
      const res = await client.api['availability-requests'].$put({ json: input });
      if (!res.ok) await throwApiError(res, '回答依頼の保存に失敗しました');
      return availabilityRequestResponseSchema.parse(await res.json());
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: AVAILABILITY_REQUESTS_QUERY_KEY }),
  });
}

/** 部門の回答依頼を取り下げる。 */
export function useDeleteAvailabilityRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (departmentCode: DepartmentCode) => {
      const res = await client.api['availability-requests'].$delete({ query: { departmentCode } });
      if (!res.ok) await throwApiError(res, '回答依頼の取り下げに失敗しました');
      return deleteAvailabilityRequestResponseSchema.parse(await res.json());
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: AVAILABILITY_REQUESTS_QUERY_KEY }),
  });
}
