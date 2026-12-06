import { Container } from '@mantine/core';
import { createFileRoute } from '@tanstack/react-router';

import { requireMinimumRole } from '@/features/auth/auth-guard';
import { ShiftTypeSettings } from '@/features/shift-types';

export const Route = createFileRoute('/shift-types')({
  beforeLoad: async (args) => {
    await requireMinimumRole(args, 'ADMIN');
  },
  component: ShiftTypesPage,
});

function ShiftTypesPage() {
  return (
    <Container size="lg" py="md">
      <ShiftTypeSettings />
    </Container>
  );
}
