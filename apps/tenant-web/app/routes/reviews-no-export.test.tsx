import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@koovela/platform-flags/react', () => ({
  useFlag: (key: string) => key === 'engagement.reviews',
}));

vi.mock('../business.ts', () => ({
  useCurrentBusiness: () => ({
    business: { business_id: '01950000-0000-7000-8000-000000000001', name: 'Salão Ágata' },
    branches: [{ branch_id: '01950000-0000-7000-8000-000000000002', name: 'Unidade Centro', timezone: 'America/Sao_Paulo' }],
  }),
}));

vi.mock('../components/reviews/use-team-reviews.ts', () => ({
  useNames: () => ({}),
  useTeamReviews: () => ({
    page: {
      summary: { average: 4.9, count_12m: 10, distribution: [5, 4, 3, 2, 1].map((rating) => ({ rating, count: rating === 5 ? 10 : 0 })) },
      professionals: [],
      unanswered_count: 0,
      items: [],
      next_cursor: null,
    },
    failed: false,
    busy: false,
    retry: () => undefined,
    more: () => undefined,
    changed: () => undefined,
  }),
}));

import ReviewsRoute from './reviews.tsx';

describe('P24 — sem botão Exportar (D74)', () => {
  it('renderiza a tela P24 sem botão nem texto "Exportar"', () => {
    const html = renderToStaticMarkup(<ReviewsRoute />);
    expect(html).toContain('data-screen-code="P24"');
    expect(html).not.toMatch(/exportar/i);
  });
});
