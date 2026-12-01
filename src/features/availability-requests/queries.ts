import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';

import type { DepartmentCode } from '@/features/departments/schema';
import { client } from '@/lib/rpc';

import {
  availabilityRequestResponseSchema,
  deleteAvailabilityRequestResponseSchema,
  type SaveAvailabilityRequestInput,
} from './schema';

const apiErrorSchema = z.object({ message: z.string().optional() });

/** 回答依頼のクエリキーの共通プレフィックス。 */
export const AVAILABILITY_REQUESTS_QUERY_KEY = ['availability-requests'] as const;

/** 失敗レスポンスの message を取り出し、なければ代替文言で Error にする。 */
async function toError(res: Response, fallback: string): Promise<Error> {
  const body = apiErrorSchema.safeParse(await res.json());
  return new Error(body.success ? (body.data.message ?? fallback) : fallback);
}

/** 部門の回答依頼を取得する（MANAGER 以上）。未設定なら request は null。 */
export function useAvailabilityRequest(departmentCode: DepartmentCode) {
  return useQuery({
    queryKey: [...AVAILABILITY_REQUESTS_QUERY_KEY, departmentCode],
    queryFn: async () => {
      const res = await client.api['availability-requests'].$get({ query: { departmentCode } });
      if (!res.ok) throw await toError(res, '回答依頼の取得に失敗しました');
      return availabilityRequestResponseSchema.parse(await res.json());
    },
  });
}

/** 部門の回答依頼を設定（上書き）する。 */
export function useSaveAvailabilityRequest() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: SaveAvailabilityRequestInput) => {
      const res = await client.api['availability-requests'].$put({ json: input });
      if (!res.ok) throw await toError(res, '回答依頼の保存に失敗しました');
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
      if (!res.ok) throw await toError(res, '回答依頼の取り下げに失敗しました');
      return deleteAvailabilityRequestResponseSchema.parse(await res.json());
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: AVAILABILITY_REQUESTS_QUERY_KEY }),
  });
}
