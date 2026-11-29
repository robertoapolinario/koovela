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

/** Último uso de cada flag (`flags:last_used:<env>:<chave>`), lido pela higiene semanal (spec 004, T059). */
export function redisLastUse(redis: RedisLike, environment: string): { mark(key: string): void; get(key: string): Promise<Date | null> } {
  return {
    mark(key) {
      void redis.set(globalKey('flags', 'last_used', environment, key), new Date().toISOString()).catch(() => undefined);
    },
    async get(key) {
      const v = await redis.get(globalKey('flags', 'last_used', environment, key));
      return v ? new Date(v) : null;
    },
  };
}
