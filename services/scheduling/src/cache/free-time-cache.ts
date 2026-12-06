import type { EpochInterval } from '@koovela/domain-time-grid';
import { redisKey, runWithTenant } from '@koovela/platform-tenancy';
import type { Redis } from 'ioredis';
import { cacheHitsTotal, cacheMissesTotal } from '../metrics.ts';

/**
 * Cache de tempo livre em Redis (T045; REQ-AGD-050/052/053):
 * Chave: `t:{tenant}:free:{professional_id}:{YYYY-MM-DD}`.
 * Nunca é fonte da verdade: quedas do Redis ou entradas ausentes caem no cálculo pelas fontes
 * e o banco (`scheduling_occupancy`) é sempre subtraído em leitura.
 */
export interface CachedWorkDay {
  readonly version: string;
  readonly intervals: readonly EpochInterval[];
  readonly updatedAt: number;
}

export interface FreeTimeCache {
  get(tenantId: string, branchId: string, professionalId: string, dateIso: string): Promise<CachedWorkDay | null>;
  set(tenantId: string, branchId: string, professionalId: string, dateIso: string, value: CachedWorkDay): Promise<void>;
  invalidateDates(tenantId: string, branchId: string, professionalId: string, dates: readonly string[]): Promise<number>;
  invalidateBranch(tenantId: string, branchId: string): Promise<number>;
  invalidateTenant(tenantId: string): Promise<number>;
}

const TTL_SECONDS = 600;

const DEL_BY_PATTERN_LUA = `
local cursor = "0"
local removed = 0
repeat
  local res = redis.call("SCAN", cursor, "MATCH", ARGV[1], "COUNT", 200)
  cursor = res[1]
  local keys = res[2]
  if #keys > 0 then
    removed = removed + redis.call("DEL", unpack(keys))
  end
until cursor == "0"
return removed
`;

export function redisFreeTimeCache(getRedis: () => Promise<Redis | null>): FreeTimeCache {
  return {
    async get(tenantId, branchId, professionalId, dateIso) {
      try {
        const redis = await getRedis();
        if (!redis) {
          cacheMissesTotal.add(1, { reason: 'no_redis' });
          return null;
        }
        const raw = await runWithTenant(tenantId, () => redis.get(redisKey('free', professionalId, branchId, dateIso)));
        if (!raw) {
          cacheMissesTotal.add(1, { reason: 'miss' });
          return null;
        }
        cacheHitsTotal.add(1);
        return JSON.parse(raw) as CachedWorkDay;
      } catch {
        cacheMissesTotal.add(1, { reason: 'error' });
        return null;
      }
    },

    async set(tenantId, branchId, professionalId, dateIso, value) {
      try {
        const redis = await getRedis();
        if (!redis) return;
        const payload = JSON.stringify(value);
        await runWithTenant(tenantId, () =>
          Promise.all([
            redis.set(redisKey('free', professionalId, branchId, dateIso), payload, 'EX', TTL_SECONDS),
            redis.set(redisKey('free', professionalId, dateIso), payload, 'EX', TTL_SECONDS),
          ]),
        );
      } catch {
        // Cache opcional; falha no Redis nunca quebra disponibilidade
      }
    },

    async invalidateDates(tenantId, branchId, professionalId, dates) {
      if (dates.length === 0) return 0;
      try {
        const redis = await getRedis();
        if (!redis) return 0;
        let removed = 0;
        await runWithTenant(tenantId, async () => {
          for (const d of dates) {
            removed += await redis.del(redisKey('free', professionalId, branchId, d));
            removed += await redis.del(redisKey('free', professionalId, d));
          }
        });
        return removed;
      } catch {
        return 0;
      }
    },

    async invalidateBranch(tenantId, branchId) {
      try {
        const redis = await getRedis();
        if (!redis) return 0;
        const pattern = runWithTenant(tenantId, () => redisKey('free', '*', branchId, '*'));
        return Number(await redis.eval(DEL_BY_PATTERN_LUA, 0, pattern));
      } catch {
        return 0;
      }
    },

    async invalidateTenant(tenantId) {
      try {
        const redis = await getRedis();
        if (!redis) return 0;
        const pattern = runWithTenant(tenantId, () => redisKey('free', '*'));
        return Number(await redis.eval(DEL_BY_PATTERN_LUA, 0, pattern));
      } catch {
        return 0;
      }
    },
  };
}
