import { Container } from '@mantine/core';
import { createFileRoute } from '@tanstack/react-router';

import { requireMinimumRole } from '@/features/auth/auth-guard';
import { UserList } from '@/features/users/components/UserList';

export const Route = createFileRoute('/users')({
  beforeLoad: async (args) => {
    await requireMinimumRole(args, 'MANAGER');
  },
  component: UsersPage,
});

function UsersPage() {
  return (
    <Container size="lg" py="md">
      <UserList />
    </Container>
  );
}
