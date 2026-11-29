import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { startRegistry, type RegistryEnv } from '../__tests__/registry-env.ts';
import { provisionWithRetry, requestProvisioning } from './provision.ts';

// T028 — 20 provisionamentos com p95 < 2 min, medido por data-model.md
// `provisioning_request.started_at`/`finished_at` (REQ-TEN-020, SC-001).
let env: RegistryEnv;
beforeAll(async () => {
  env = await startRegistry();
});
afterAll(async () => env?.stop());

const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1] as number;

describe('latência do provisionamento', () => {
  it('p95 de 20 provisionamentos abaixo de 2 minutos', async () => {
    const deps = { db: env.db, migrator: env.admin, baselines: env.baselines };
    const ids: string[] = [];
    // 4 em paralelo, como os workers em produção
    for (let i = 0; i < 5; i++) {
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          const v = await requestProvisioning(env.db, { tenantId: newId(), idempotencyKey: newId(), synthetic: true, actor: { type: 'sre', id: 'sre-test' }, correlationId: newId() });
          expect(await provisionWithRetry(deps, v.request_id)).toBe('succeeded');
          ids.push(v.request_id);
        }),
      );
    }
    const rows = await env.db.selectFrom('tenancy_provisioning_request').select(['started_at', 'finished_at']).where('status', '=', 'succeeded').execute();
    expect(rows).toHaveLength(20);
    const seconds = rows.map((r) => ((r.finished_at as Date).getTime() - (r.started_at as Date).getTime()) / 1000);
    console.log(`provisionamento: p95 ${p95(seconds).toFixed(2)} s, máx ${Math.max(...seconds).toFixed(2)} s`);
    expect(p95(seconds)).toBeLessThan(120);
  });
});
