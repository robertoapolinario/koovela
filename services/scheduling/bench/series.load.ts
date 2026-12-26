import { performance } from 'node:perf_hooks';
import { newId } from '@koovela/platform-outbox';
import { ownerCaller, startSchedulingEnv, type SchedulingEnv } from '../src/__tests__/scheduling-env.ts';
import { redisFreeTimeCache } from '../src/cache/free-time-cache.ts';
import { testNoteCrypto } from '../src/crypto.ts';
import { createManualAppointment } from '../src/manual/manual.ts';
import { createSeries } from '../src/series/create.ts';
import { seriesMaterializeJob } from '../src/series/runtime.ts';

/**
 * Desempenho das séries (spec 013, T039/T049; plano, "Performance Goals"), com MySQL e Redis reais em contêiner:
 * - criação de série (4 vezes futuras, com a proteção da 008): p95 ≤ 2 s;
 * - materializador diário de 500 tenants: ≤ 15 min.
 * Catálogo, equipe e tenancy respondem da memória: a medida não inclui a rede entre serviços.
 * Uso: `pnpm --filter @koovela/svc-scheduling bench:series [tenants=500] [séries por tenant=4]`
 */
const TENANTS = Number(process.argv[2] ?? 500);
const SERIES_PER_TENANT = Number(process.argv[3] ?? 4);
const BUDGET_CREATE_P95_MS = 2_000;
const BUDGET_JOB_MS = 15 * 60_000;

const NOW = new Date('2026-08-01T10:00:00.000Z');
const DAY_MS = 86_400_000;
/** Depois da 1ª vez de cada série: falta criar uma por série, como numa semana comum. */
const JOB_AT = new Date('2026-08-12T10:00:00.000Z');

const workDays = Array.from({ length: 120 }, (_, i) => new Date(NOW.getTime() + i * DAY_MS).toISOString().slice(0, 10)).map((d) => ({
  start: `${d}T11:00:00.000Z`,
  end: `${d}T22:00:00.000Z`,
}));

async function seedTenant(env: SchedulingEnv): Promise<{ tenantId: string; origins: { appointmentId: string; consumerId: string }[] }> {
  const tenantId = await env.provision();
  const [businessId, branchId, serviceId] = [newId(), newId(), newId()];
  env.state.businessesByTenant.set(tenantId, [
    {
      business_id: businessId,
      state: 'published',
      vertical_code: 'beauty',
      cluster: 'A',
      category: 'Estética',
      health_restrictions: false,
      price_display: 'public',
      branches: [{ branch_id: branchId, name: 'Matriz', timezone: 'America/Sao_Paulo', state: 'active' }],
    } as never,
  ]);
  env.state.services.set(serviceId, {
    service_id: serviceId,
    service_version_id: newId(),
    branch_price_version_id: newId(),
    name: 'Corte',
    duration_min: 30,
    prep_min: 0,
    cleanup_min: 0,
    price_kind: 'fixed',
    price: { amount_cents: 8000n, currency: 'BRL' },
    visibility: 'public',
  });
  const pros = Array.from({ length: SERIES_PER_TENANT }, () => newId());
  env.state.eligibleByBranchItem.set(
    `${branchId}:service:${serviceId}`,
    pros.map((professional_id) => ({ professional_id, person_id: null, display_name: 'Pro', duration_min: null, valid_from: '2026-01-01T00:00:00Z' })),
  );
  const origins: { appointmentId: string; consumerId: string }[] = [];
  for (const professionalId of pros) {
    env.state.workIntervalsByProBranch.set(`${professionalId}:${branchId}`, { version: 'v1', intervals: workDays });
    const consumerId = newId();
    const appt = await createManualAppointment(
      { tenant: env.spaces.tenant(tenantId), projections: env.spaces.projections, ports: env.ports, noteCrypto: testNoteCrypto(), getRedis: async () => env.redis, now: () => NOW },
      {
        tenantId,
        caller: ownerCaller(tenantId),
        branchId,
        itemKind: 'service',
        itemId: serviceId,
        professionalId,
        startIso: '2026-08-10T13:00:00.000Z',
        consumerId,
        exceedFutureLimit: true,
        correlationId: newId(),
      },
    );
    origins.push({ appointmentId: appt.appointment_id, consumerId });
  }
  return { tenantId, origins };
}

const p95Of = (ms: number[]): number => [...ms].sort((a, b) => a - b)[Math.floor(ms.length * 0.95)] ?? 0;

async function main() {
  const env = await startSchedulingEnv({ withRedis: true });
  try {
    const latencies: number[] = [];
    for (let t = 0; t < TENANTS; t += 1) {
      const { tenantId, origins } = await seedTenant(env);
      const deps = { tenant: env.spaces.tenant(tenantId), projections: env.spaces.projections, ports: env.ports, getRedis: async () => env.redis, now: () => NOW };
      for (const o of origins) {
        const t0 = performance.now();
        const s = await createSeries(deps, {
          tenantId,
          appointmentId: o.appointmentId,
          creator: { kind: 'consumer', consumerId: o.consumerId },
          rule: { frequency: 'weekly', ends: 'never', payment_mode: 'on_site' },
          correlationId: newId(),
        });
        latencies.push(performance.now() - t0);
        if (s.occurrences.filter((x) => x.state === 'materialized').length !== 4) throw new Error('a série não criou as 4 vezes futuras');
      }
    }

    const job = seriesMaterializeJob(() => env.spaces, () => env.ports, () => redisFreeTimeCache(async () => env.redis), () => JOB_AT, async () => env.redis);
    const t0 = performance.now();
    const created = await job.run(env.root as never);
    const jobMs = performance.now() - t0;
    const expected = TENANTS * SERIES_PER_TENANT;
    if (created !== expected) throw new Error(`o materializador criou ${created} vezes; eram esperadas ${expected}`);

    const createP95 = p95Of(latencies);
    const passed = createP95 <= BUDGET_CREATE_P95_MS && jobMs <= BUDGET_JOB_MS;
    console.log(
      JSON.stringify({
        benchmark: 'scheduling.series',
        tenants: TENANTS,
        series: expected,
        create_p95_ms: Math.round(createP95),
        budget_create_p95_ms: BUDGET_CREATE_P95_MS,
        materializer_ms: Math.round(jobMs),
        budget_materializer_ms: BUDGET_JOB_MS,
        passed,
      }),
    );
    if (!passed) process.exitCode = 1;
  } finally {
    await env.stop();
  }
}

await main();
