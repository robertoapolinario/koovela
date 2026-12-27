import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { assertFutureLimitForConsumer, incrementFutureCounter } from './counters.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: false });
});
afterAll(async () => env?.stop());

describe('contador de agendamentos futuros sob concorrência (spec 009)', () => {
  it('não sofre deadlock quando várias transações criam/incrementam o mesmo contador ao mesmo tempo', async () => {
    const tenantId = await env.provision();
    const tenant = env.spaces.tenant(tenantId);
    const now = new Date('2026-08-03T12:00:00.000Z');

    for (let round = 0; round < 15; round += 1) {
      const businessId = newId();
      const consumerId = newId();
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () =>
          tenant.transaction().execute(async (trx) => {
            await assertFutureLimitForConsumer(trx, { businessId, consumerId });
            return incrementFutureCounter(trx, { businessId, consumerId, enforceLimit: true, now });
          }),
        ),
      );

      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(
        rejected.map((r) => (r.reason as { code?: string; message?: string }).code ?? String(r.reason)),
        `rodada ${round} teve erro inesperado (deadlock?)`,
      ).toEqual([]);

      const row = await tenant
        .selectFrom('scheduling_consumer_future_counter')
        .select('future_count')
        .where('business_id', '=', uuidToBin(businessId))
        .where('consumer_id', '=', uuidToBin(consumerId))
        .executeTakeFirstOrThrow();
      expect(Number(row.future_count)).toBe(4);
    }
  });
});
