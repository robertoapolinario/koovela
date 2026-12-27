import { loadKeys } from '@koovela/platform-config';
import { redisSnapshotSource, ServerFlags, type SnapshotSource } from '@koovela/platform-flags';
import { createLogger } from '@koovela/platform-logger';
import { Redis } from 'ioredis';
import { configValue } from './config.ts';

const NULL_SOURCE: SnapshotSource = { get: async () => null };
const flagLog = createLogger({ service: 'payments-flags', level: 'info' });

let sharedFlags: ServerFlags | undefined;
let redisClient: Redis | undefined;
let redisInitStarted = false;

function initRedisFlags(): void {
  if (redisInitStarted) return;
  redisInitStarted = true;
  if (!configValue('REDIS_URL')) return;
  try {
    const { REDIS_URL, KOOVELA_ENV } = loadKeys(['REDIS_URL', 'KOOVELA_ENV']);
    redisClient = new Redis(String(REDIS_URL), {
      maxRetriesPerRequest: 2,
      lazyConnect: true,
    });
    const envName = String(KOOVELA_ENV);
    sharedFlags = new ServerFlags(redisSnapshotSource(redisClient as never, envName), {
      pollMs: 30_000,
    });
    sharedFlags.start();
  } catch (err) {
    flagLog.warn(
      { err: err instanceof Error ? err.name : 'unknown_error' },
      'falha ao inicializar flags do payments no Redis; mantendo valores seguros de flags.yaml',
    );
  }
}

/**
 * Instância compartilhada de `ServerFlags` para o domínio `payments` (T004/T075):
 * lê o mesmo snapshot no Redis (`flags:snapshot:<env>`) publicado pelo back-office.
 * Sem `REDIS_URL` ou antes do primeiro snapshot, retorna os valores seguros de `flags.yaml`
 * (`payments.enabled = false`, `payments.checkout_kill = true`).
 */
export function sharedPaymentsFlags(): ServerFlags {
  if (!sharedFlags) {
    initRedisFlags();
  }
  sharedFlags ??= new ServerFlags(NULL_SOURCE, { pollMs: 30_000 });
  return sharedFlags;
}

export async function closePaymentsFlags(): Promise<void> {
  sharedFlags?.stop();
  sharedFlags = undefined;
  redisInitStarted = false;
  if (redisClient) {
    const client = redisClient;
    redisClient = undefined;
    await client.quit().catch(() => client.disconnect());
  }
}
