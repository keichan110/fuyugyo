import { Container } from '@mantine/core';
import { createFileRoute } from '@tanstack/react-router';

import { requireMinimumRole } from '@/features/auth/auth-guard';
import { CertificationList } from '@/features/certifications/components/CertificationList';

export const Route = createFileRoute('/certifications')({
  beforeLoad: async (args) => {
    await requireMinimumRole(args, 'MANAGER');
  },
  component: CertificationsPage,
});

function CertificationsPage() {
  return (
    <Container size="lg" py="md">
      <CertificationList />
    </Container>
  );
}
