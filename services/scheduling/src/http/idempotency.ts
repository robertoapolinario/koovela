import type { Redis } from 'ioredis';
import { redisKey, runWithTenant } from '@koovela/platform-tenancy';

export interface IdempotencyStore {
  withIdempotency<T>(
    scopeKey: string,
    op: string,
    idemKey: string,
    status: number,
    fn: () => Promise<T>,
  ): Promise<{ readonly status: number; readonly body: T }>;
}

/** Cache idempotente por escopo + operação + Idempotency-Key (TTL 24 h em Redis com fallback em memória). */
export function createIdempotencyStore(getRedis: () => Promise<Redis | null>): IdempotencyStore {
  const local = new Map<string, { status: number; body: unknown }>();

  return {
    async withIdempotency<T>(
      scopeKey: string,
      op: string,
      idemKey: string,
      status: number,
      fn: () => Promise<T>,
    ): Promise<{ readonly status: number; readonly body: T }> {
      const memKey = `${scopeKey}:${op}:${idemKey}`;
      const hit = local.get(memKey);
      if (hit) return { status: hit.status, body: hit.body as T };

      const redis = await getRedis().catch(() => null);
      const encodedOp = encodeURIComponent(op);
      const encodedIdem = encodeURIComponent(idemKey);
      if (redis) {
        const cached = await runWithTenant(scopeKey, () =>
          redis.get(redisKey('idem', 'sched_appt', encodedOp, encodedIdem)),
        ).catch(() => null);
        if (cached) {
          return JSON.parse(cached) as { status: number; body: T };
        }
      }

      const body = await fn();
      const res = { status, body };
      local.set(memKey, res);
      if (local.size > 5000) local.clear();
      if (redis) {
        await runWithTenant(scopeKey, () =>
          redis.set(redisKey('idem', 'sched_appt', encodedOp, encodedIdem), JSON.stringify(res), 'EX', 86_400),
        ).catch(() => undefined);
      }
      return res;
    },
  };
}
