/**
 * 掲示用シフト表の公開リンクの発行（クライアント専用）。
 */

import { useMutation } from '@tanstack/react-query';

import type { DepartmentCode } from '@/features/departments/schema';
import { throwApiError } from '@/lib/api-error';
import { client } from '@/lib/rpc';

import { postingLinkSchema, type PostingLink } from './schema';

/** 選んだ部門のシフト表 PDF の公開リンクを発行する。 */
export function useIssuePostingLink() {
  return useMutation<PostingLink, Error, DepartmentCode>({
    mutationFn: async (departmentCode) => {
      const res = await client.api.postings.links.$post({ json: { departmentCode } });
      if (!res.ok) await throwApiError(res, 'リンクの発行に失敗しました');
      return postingLinkSchema.parse(await res.json());
    },
  });
}
