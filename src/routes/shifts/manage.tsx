import { Container } from '@mantine/core';
import { createFileRoute } from '@tanstack/react-router';

import { requireMinimumRole } from '@/features/auth/auth-guard';
import { ShiftDepartmentEntry } from '@/features/shifts/components/ShiftDepartmentEntry';
import { ShiftManager } from '@/features/shifts/components/ShiftManager';
import { parseShiftManagerSearch } from '@/features/shifts/manager-search';

/**
 * `/shifts/manage` — シフト管理画面。
 *
 * 認証は親レイアウト（`shifts/route.tsx`）で担保済み。ここでは MANAGER 以上の
 * ロールチェックのみを行う。
 */
export const Route = createFileRoute('/shifts/manage')({
  validateSearch: parseShiftManagerSearch,
  beforeLoad: async (args) => {
    await requireMinimumRole(args, 'MANAGER');
  },
  component: ShiftManagePage,
});

function ShiftManagePage() {
  const { department } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <Container size="xl" py={{ base: 0, sm: 'md' }}>
      {department ? (
        <ShiftManager key={department} departmentCode={department} />
      ) : (
        <ShiftDepartmentEntry
          onSelect={(selected) => {
            void navigate({ search: { department: selected } });
          }}
        />
      )}
    </Container>
  );
}
