import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { throwApiError } from '@/lib/api-error';
import { client } from '@/lib/rpc';

import {
  instructorCertificationSchema,
  instructorListSchema,
  instructorSchema,
  instructorWithCertificationsSchema,
  linkedInstructorSchema,
  type ChangeInstructorStatusInput,
  type CreateInstructorInput,
  type Instructor,
  type InstructorCertification,
  type InstructorListItem,
  type InstructorWithCertifications,
  type LinkedInstructor,
  type UpdateInstructorInput,
} from './schema';

/** Instructor 関連クエリキー */
export const INSTRUCTORS_QUERY_KEY = ['instructors'] as const;

/**
 * インストラクター一覧を取得する（保有 Certification バッジ付き）。
 * @param status - 指定するとそのステータスのみ返す（省略時は ACTIVE のみ）
 */
export function useInstructors(status?: string) {
  return useQuery<InstructorListItem[]>({
    queryKey: [...INSTRUCTORS_QUERY_KEY, { status }],
    queryFn: async () => {
      const query: Record<string, string> = {};
      if (status) query['status'] = status;

      const res = await client.api.instructors.$get({ query });
      if (!res.ok) {
        throw new Error('インストラクター一覧の取得に失敗しました');
      }
      return instructorListSchema.parse(await res.json());
    },
  });
}

/**
 * インストラクターを1件取得する（Certification 一覧付き）。
 * @param id - 対象インストラクターの ID
 */
export function useInstructor(id: string) {
  return useQuery<InstructorWithCertifications>({
    queryKey: [...INSTRUCTORS_QUERY_KEY, id],
    queryFn: async () => {
      const res = await client.api.instructors[':id'].$get({ param: { id } });
      if (!res.ok) {
        throw new Error('インストラクターの取得に失敗しました');
      }
      return instructorWithCertificationsSchema.parse(await res.json());
    },
    enabled: !!id,
  });
}

/**
 * アカウント表示用に、本人に紐付いたインストラクターを1件取得する（notes なし）。
 * MEMBER でも取得できるよう、備考を持たないスキーマで parse する。
 * @param id - 紐付け先インストラクターの ID
 */
export function useLinkedInstructor(id: string) {
  return useQuery<LinkedInstructor>({
    queryKey: [...INSTRUCTORS_QUERY_KEY, id, 'linked'],
    queryFn: async () => {
      const res = await client.api.instructors[':id'].$get({ param: { id } });
      if (!res.ok) {
        throw new Error('インストラクターの取得に失敗しました');
      }
      return linkedInstructorSchema.parse(await res.json());
    },
    enabled: !!id,
  });
}

/**
 * インストラクターを作成するミューテーション。
 * 成功後は一覧キャッシュを無効化する。
 */
export function useCreateInstructor() {
  const queryClient = useQueryClient();
  return useMutation<Instructor, Error, CreateInstructorInput>({
    mutationFn: async (input) => {
      const res = await client.api.instructors.$post({ json: input });
      if (!res.ok) await throwApiError(res, 'インストラクターの作成に失敗しました');
      return instructorSchema.parse(await res.json());
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: INSTRUCTORS_QUERY_KEY });
    },
  });
}

/**
 * インストラクター情報を更新するミューテーション。
 * 成功後は該当インストラクターと一覧キャッシュを無効化する。
 */
export function useUpdateInstructor(id: string) {
  const queryClient = useQueryClient();
  return useMutation<Instructor, Error, UpdateInstructorInput>({
    mutationFn: async (input) => {
      const res = await client.api.instructors[':id'].$patch({
        param: { id },
        json: input,
      });
      if (!res.ok) await throwApiError(res, 'インストラクターの更新に失敗しました');
      return instructorSchema.parse(await res.json());
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: INSTRUCTORS_QUERY_KEY });
    },
  });
}

/**
 * インストラクターのステータスを変更するミューテーション。
 * 成功後は一覧キャッシュを無効化する。
 */
export function useChangeInstructorStatus(id: string) {
  const queryClient = useQueryClient();
  return useMutation<Instructor, Error, ChangeInstructorStatusInput>({
    mutationFn: async (input) => {
      const res = await client.api.instructors[':id']['change-status'].$post({
        param: { id },
        json: input,
      });
      if (!res.ok) await throwApiError(res, 'ステータスの変更に失敗しました');
      return instructorSchema.parse(await res.json());
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: INSTRUCTORS_QUERY_KEY });
    },
  });
}

/**
 * Certification を割り当てるミューテーション。
 * instructorId は変数で受け取るため、作成直後の新規インストラクターにも使用できる。
 * 成功後は一覧・詳細キャッシュを無効化する。
 */
export function useAssignCertification() {
  const queryClient = useQueryClient();
  return useMutation<
    InstructorCertification,
    Error,
    { instructorId: string; certificationId: string }
  >({
    mutationFn: async ({ instructorId, certificationId }) => {
      const res = await client.api.instructors[':id'].certifications.$post({
        param: { id: instructorId },
        json: { certificationId },
      });
      if (!res.ok) await throwApiError(res, '資格の割り当てに失敗しました');
      return instructorCertificationSchema.parse(await res.json());
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: INSTRUCTORS_QUERY_KEY });
    },
  });
}

/**
 * Certification を解除するミューテーション。
 * instructorId は変数で受け取る。成功後は一覧・詳細キャッシュを無効化する。
 */
export function useUnassignCertification() {
  const queryClient = useQueryClient();
  return useMutation<void, Error, { instructorId: string; certificationId: string }>({
    mutationFn: async ({ instructorId, certificationId }) => {
      const res = await client.api.instructors[':id'].certifications[':certId'].$delete({
        param: { id: instructorId, certId: certificationId },
      });
      if (!res.ok) await throwApiError(res, '資格の解除に失敗しました');
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: INSTRUCTORS_QUERY_KEY });
    },
  });
}
