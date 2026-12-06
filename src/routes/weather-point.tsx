import { Container } from '@mantine/core';
import { createFileRoute } from '@tanstack/react-router';

import { requireMinimumRole } from '@/features/auth/auth-guard';
import { WeatherPointSettings } from '@/features/weather';

export const Route = createFileRoute('/weather-point')({
  beforeLoad: async (args) => {
    await requireMinimumRole(args, 'ADMIN');
  },
  component: WeatherPointPage,
});

function WeatherPointPage() {
  return (
    <Container size="lg" py="md">
      <WeatherPointSettings />
    </Container>
  );
}
