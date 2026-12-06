import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { datesBetweenUtc } from '@koovela/domain-time-grid';
import { redisKey, runWithTenant } from '@koovela/platform-tenancy';
import type { Redis } from 'ioredis';

/**
 * Lock distribuído por Redis em ordem lexicográfica (T022; REQ-AGD-020; research R3):
 * - Chaves por profissional e por recurso para cada data local interceptada pela janela:
 *   `t:{tenant}:lock:prof:{id}:{YYYY-MM-DD}` e `t:{tenant}:lock:res:{id}:{YYYY-MM-DD}`.
 * - Token único de posse + liberação por script Lua.
 * - Falha de conexão ao Redis degrada para a PK de células no MySQL (T019).
 */
export interface LockTarget {
  readonly kind: 'prof' | 'res';
  readonly id: string;
  readonly start: Date;
  readonly end: Date;
}

export interface AcquiredLock {
  readonly acquired: boolean;
  readonly keys: readonly string[];
  release(): Promise<void>;
}

interface OrderedKeySpec {
  readonly fullKey: string;
  readonly kind: 'prof' | 'res';
  readonly id: string;
  readonly date: string;
}

const RELEASE_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

const LOCK_TTL_MS = 5000;
const LOCK_BUDGET_MS = 2000;

function orderedLockSpecs(tenantId: string, timeZone: string, targets: readonly LockTarget[]): OrderedKeySpec[] {
  const map = new Map<string, OrderedKeySpec>();
  for (const t of targets) {
    const dates = datesBetweenUtc(t.start, t.end, timeZone);
    for (const d of dates) {
      const fullKey = runWithTenant(tenantId, () => redisKey('lock', t.kind, t.id, d));
      if (!map.has(fullKey)) {
        map.set(fullKey, { fullKey, kind: t.kind, id: t.id, date: d });
      }
    }
  }
  return [...map.values()].sort((a, b) => a.fullKey.localeCompare(b.fullKey));
}

export function buildOrderedLockKeys(tenantId: string, timeZone: string, targets: readonly LockTarget[]): string[] {
  return orderedLockSpecs(tenantId, timeZone, targets).map((s) => s.fullKey);
}

async function releaseKeys(redis: Redis, keys: readonly string[], token: string): Promise<void> {
  await Promise.all(keys.map((k) => redis.eval(RELEASE_LUA, 1, k, token).catch(() => 0)));
}

export async function acquireDistributedLocks(
  getRedis: () => Promise<Redis | null>,
  tenantId: string,
  timeZone: string,
  targets: readonly LockTarget[],
): Promise<AcquiredLock> {
  const specs = orderedLockSpecs(tenantId, timeZone, targets);
  const keys = specs.map((s) => s.fullKey);
  if (specs.length === 0) {
    return { acquired: true, keys: [], release: async () => undefined };
  }

  let redis: Redis | null = null;
  try {
    redis = await getRedis();
  } catch {
    redis = null;
  }
  if (!redis) {
    return { acquired: false, keys, release: async () => undefined };
  }

  const token = randomBytes(16).toString('hex');
  const deadline = Date.now() + LOCK_BUDGET_MS;

  while (Date.now() <= deadline) {
    const held: string[] = [];
    let failed = false;
    try {
      await runWithTenant(tenantId, async () => {
        for (const sp of specs) {
          const res = await redis!.set(redisKey('lock', sp.kind, sp.id, sp.date), token, 'PX', LOCK_TTL_MS, 'NX');
          if (res === 'OK') {
            held.push(sp.fullKey);
          } else {
            failed = true;
            break;
          }
        }
      });
    } catch {
      await releaseKeys(redis, held, token);
      return { acquired: false, keys, release: async () => undefined };
    }

    if (!failed) {
      return {
        acquired: true,
        keys,
        release: () => releaseKeys(redis!, held, token),
      };
    }

    await releaseKeys(redis, held, token);
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await delay(Math.min(remaining, 12 + Math.floor(Math.random() * 20)));
  }

  return { acquired: false, keys, release: async () => undefined };
}
