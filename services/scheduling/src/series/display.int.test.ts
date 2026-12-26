import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ownerCaller, startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { NOW, seed, type Seeded } from '../__tests__/series-seed.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { withDisplay } from './display.ts';
import { listProfessionalSeriesMarks } from './marks.ts';
import { materializeSeries } from './materializer.ts';
import { listConsumerSeries } from './view.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const run = (s: Seeded) => materializeSeries(s.deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });

describe('"Minhas séries" com nomes e sinal (T048; REQ-SER-050)', () => {
  it('traz estabelecimento, serviço, profissional e o sinal calculado sobre o preço da vez', async () => {
    const s = await seed(env, { afterN: 10 });
    await run(s);
    const asked: unknown[] = [];
    let summaries = 0;
    const ports: SchedulingPorts = {
      ...env.ports,
      tenancy: {
        ...env.ports.tenancy,
        async getBusinessesSummary(i) {
          summaries += 1;
          return (await env.ports.tenancy.getBusinessesSummary(i)).map((b) => ({ ...b, name: 'Fisio Pinheiros', slug: 'fisio-pinheiros' }));
        },
      },
      policy: {
        async getActivePolicyVersion(i) {
          asked.push({ businessId: i.businessId, consumerId: i.consumerId, priceCents: i.priceCents });
          return { policy_version_id: newId(), requires_payment: true, deposit_cents: 2400n };
        },
      },
    };
    const views = await listConsumerSeries(s.deps.tenant, s.consumerId);
    const items = await withDisplay({ ...s.deps, ports }, s.tenantId, [...views, ...views]);
    expect(items[0]!.display).toEqual({
      business_name: 'Fisio Pinheiros',
      business_slug: 'fisio-pinheiros',
      service_name: 'Corte',
      professional_name: 'Pro',
      deposit: { amount_cents: 2400, currency: 'BRL' },
    });
    expect(asked[0]).toEqual({ businessId: s.businessId, consumerId: s.consumerId, priceCents: 8000n });
    expect(summaries).toBe(1);
  });

  it('não mostra sinal com preço oculto e não inventa nomes sem agendamento', async () => {
    const s = await seed(env, {});
    const before = await withDisplay(s.deps, s.tenantId, await listConsumerSeries(s.deps.tenant, s.consumerId));
    expect(before[0]!.display).toBeNull();
    await run(s);
    const policy: NonNullable<SchedulingPorts['policy']> = {
      getActivePolicyVersion: async () => ({ policy_version_id: newId(), requires_payment: true, deposit_cents: 2400n }),
    };
    const tenancy: SchedulingPorts['tenancy'] = {
      ...env.ports.tenancy,
      getBusinessesSummary: async (i) => (await env.ports.tenancy.getBusinessesSummary(i)).map((b) => ({ ...b, price_display: 'never' as const })),
    };
    const items = await withDisplay({ ...s.deps, ports: { ...env.ports, policy, tenancy } }, s.tenantId, await listConsumerSeries(s.deps.tenant, s.consumerId));
    expect(items[0]!.display).toMatchObject({ service_name: 'Corte', deposit: null });
  });
});

describe('marca "série n/N" na agenda do profissional (T048; REQ-SER-051)', () => {
  it('traz só as vezes do próprio profissional na janela, com o total quando a série tem fim', async () => {
    const s = await seed(env, { afterN: 10 });
    await run(s);
    const mine = await listProfessionalSeriesMarks(s.deps.tenant, ownerCaller(s.tenantId, s.proId), NOW);
    expect(mine).toEqual([{ appointment_id: expect.any(String), series_id: s.seriesId, sequence: 2, occurrence_count: 10 }]);
    expect(await listProfessionalSeriesMarks(s.deps.tenant, ownerCaller(s.tenantId), NOW)).toEqual([]);
    expect(await listProfessionalSeriesMarks(s.deps.tenant, { ...ownerCaller(s.tenantId, s.proId), branchScope: [newId()] }, NOW)).toEqual([]);
  });

  it('série sem fim não tem total', async () => {
    const s = await seed(env, {});
    await run(s);
    const [mark] = await listProfessionalSeriesMarks(s.deps.tenant, ownerCaller(s.tenantId, s.proId), NOW);
    expect(mark).toMatchObject({ sequence: 2, occurrence_count: null });
  });
});
