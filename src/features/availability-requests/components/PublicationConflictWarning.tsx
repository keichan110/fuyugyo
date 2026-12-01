import { Text } from '@mantine/core';

import { WarningAlert } from '@/components/AppAlert';
import { DEPARTMENT_LABELS } from '@/features/departments/schema';

import type { AvailabilityRequest } from '../schema';
import { formatRequestDate } from './format';

/**
 * 公開確認で、回答依頼の締切前に対象期間の日を公開しようとしていることを警告する。
 * 公開の操作自体は妨げない。
 *
 * @param request - 重なった回答依頼
 */
export function PublicationConflictWarning({ request }: { request: AvailabilityRequest }) {
  return (
    <WarningAlert title="回答依頼の締切前です">
      <Text size="sm">
        {DEPARTMENT_LABELS[request.departmentCode]}のシフト希望は対象期間{' '}
        {formatRequestDate(request.startDate)}〜{formatRequestDate(request.endDate)} を締切{' '}
        {formatRequestDate(request.deadlineDate)}{' '}
        まで受け付けています。公開すると、公開した日の希望は変更できなくなります。
      </Text>
    </WarningAlert>
  );
}
