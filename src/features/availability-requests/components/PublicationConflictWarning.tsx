import { Text } from '@mantine/core';

import { WarningAlert } from '@/components/AppAlert';
import { DEPARTMENT_LABELS, type DepartmentCode } from '@/features/departments/schema';

import { findPublicationConflict } from '../publication-warning';
import { useAvailabilityRequest } from '../queries';
import { formatRequestDate } from './format';

/**
 * 公開確認で、回答依頼の締切日まで（当日を含む）に対象期間の日を公開しようとしていることを警告する。
 * 公開の操作自体は妨げない。
 *
 * @param props - 部門と新たに公開する日
 */
export function PublicationConflictWarning({
  departmentCode,
  dates,
}: {
  departmentCode: DepartmentCode;
  dates: string[];
}) {
  const availabilityRequest = useAvailabilityRequest(departmentCode);
  const request = findPublicationConflict(availabilityRequest.data?.request, dates);
  if (!request) return null;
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
