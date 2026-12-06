import { Container } from '@mantine/core';
import { createFileRoute } from '@tanstack/react-router';

import { requireMinimumRole } from '@/features/auth/auth-guard';
import { InstructorList } from '@/features/instructors/components/InstructorList';

export const Route = createFileRoute('/instructors')({
  beforeLoad: async (args) => {
    await requireMinimumRole(args, 'MANAGER');
  },
  component: InstructorsPage,
});

function InstructorsPage() {
  return (
    <Container size="lg" py="md">
      <InstructorList />
    </Container>
  );
}
