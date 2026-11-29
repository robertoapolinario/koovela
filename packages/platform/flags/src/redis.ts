import { globalKey } from '@koovela/platform-tenancy';
import type { SnapshotSource } from './server-provider.ts';
import type { FlagSnapshot } from './types.ts';

/**
 * Snapshot das flags no Redis (`flags:snapshot:<env>`; research R10). Dado global por definição: as
 * regras valem para a plataforma e a avaliação por tenant acontece em quem lê.
 */
export interface RedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
}

const keyOf = (environment: string) => globalKey('flags', 'snapshot', environment);

export function redisSnapshotSource(redis: RedisLike, environment: string): SnapshotSource {
  return {
    async get() {
      const raw = await redis.get(keyOf(environment));
      return raw ? (JSON.parse(raw) as FlagSnapshot) : null;
    },
  };
}

export function redisSnapshotStore(redis: RedisLike, environment: string): { write(s: FlagSnapshot): Promise<void> } {
  return {
    async write(s) {
      await redis.set(keyOf(environment), JSON.stringify(s));
    },
  };
}
