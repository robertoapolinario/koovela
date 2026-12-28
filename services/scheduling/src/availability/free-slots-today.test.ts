import { describe, expect, it, vi } from 'vitest';
import type { SchedulingPorts } from '../clients/index.ts';
import { computeAvailability } from './free-slots.ts';

/**
 * Issue #256 item 1: serviço criado hoje (valid_from = agora) devolvia 404 ao consultar hoje
 * porque computeAvailability passava 00:00 local como `at` para getServiceVersionAt.
 */
describe('computeAvailability — serviço criado hoje (#256)', () => {
  it('consulta getServiceVersionAt com `now` (e não 00:00 local) quando fromDateIso é hoje', async () => {
    const now = new Date('2026-12-28T17:30:00.000Z'); // 14:30 America/Sao_Paulo
    const createdAt = new Date('2026-12-28T17:00:00.000Z'); // 14:00 America/Sao_Paulo (criado hoje)

    const getServiceVersionAt = vi.fn(async ({ at }: { at: Date }) => {
      // Simula o catálogo: versão só existe a partir de createdAt.
      if (at.getTime() < createdAt.getTime()) return null;
      return {
        service_id: '01900000-0000-7000-8000-0000000000s1'.replace('s', 'a'),
        version_id: '01900000-0000-7000-8000-0000000000v1'.replace('v', 'b'),
        name: 'Corte criado hoje',
        duration_min: 30,
        prep_min: 0,
        cleanup_min: 0,
        price_cents: 5000n,
        visibility: 'public' as const,
      };
    });

    const ports = {
      tenancy: {
        getTenantState: async () => 'active',
        getBusinessesSummary: async () => [
          {
            business_id: '01900000-0000-7000-8000-000000000010',
            state: 'published',
            branches: [{ branch_id: '01900000-0000-7000-8000-000000000020', timezone: 'America/Sao_Paulo', state: 'active' }],
          },
        ],
      },
      catalog: {
        isItemPubliclyVisible: async () => true,
        getServiceVersionAt,
        getComboPlan: async () => null,
      },
      workforce: {
        listEligibleProfessionals: async () => [],
      },
      subjectDuration: {
        resolveDuration: async ({ baseDurationMin }: { baseDurationMin: number }) => ({
          durationMin: baseDurationMin,
          durationRuleVersionId: null,
        }),
      },
    } as unknown as SchedulingPorts;

    const fakeTenant = {
      selectFrom: () => ({
        selectAll: () => ({
          where: () => ({
            orderBy: () => ({
              executeTakeFirst: async () => undefined,
            }),
          }),
        }),
      }),
    } as never;

    const res = await computeAvailability(
      { tenant: fakeTenant, ports, now: () => now },
      {
        tenantId: '01900000-0000-7000-8000-000000000001',
        branchId: '01900000-0000-7000-8000-000000000020',
        itemKind: 'service',
        itemId: '01900000-0000-7000-8000-0000000000a1',
        fromDateIso: '2026-12-28',
        days: 1,
        mode: 'consumer',
      },
    );

    expect(getServiceVersionAt).toHaveBeenCalledTimes(1);
    const passedAt = getServiceVersionAt.mock.calls[0]![0].at;
    expect(passedAt.getTime()).toBe(now.getTime());
    expect(res.days).toHaveLength(1);
    expect(res.days[0]!.date).toBe('2026-12-28');
  });
});
