import { Redis } from 'ioredis';
import { loadKeys } from '@koovela/platform-config';
import { redisSnapshotSource, ServerFlags } from '@koovela/platform-flags';
import { createLogger } from '@koovela/platform-logger';

export type Enabled = (tenantId: string) => boolean;

const log = createLogger({ service: 'engagement', level: 'info' });

let flags: ServerFlags | undefined;
let firstLoad: Promise<void> | undefined;

async function start(): Promise<void> {
  try {
    const { REDIS_URL, KOOVELA_ENV } = loadKeys(['REDIS_URL', 'KOOVELA_ENV']);
    const redis = new Redis(String(REDIS_URL), { maxRetriesPerRequest: 2 });
    flags = new ServerFlags(redisSnapshotSource(redis as never, String(KOOVELA_ENV)), { pollMs: 30_000 });
    flags.start();
    await flags.refresh();
  } catch (err) {
    log.warn({ err }, 'flags indisponíveis; as avaliações seguem desligadas');
  }
}

/**
 * Flag de liberação da spec 016 (`engagement.reviews`), lida do mesmo snapshot no Redis que a borda usa.
 * Espera a primeira leitura; sem o snapshot, vale `false` (segura).
 */
export async function reviewsEnabled(): Promise<Enabled> {
  await (firstLoad ??= start());
  return (tenantId) => flags?.isEnabled('engagement.reviews', { tenantId }) ?? false;
}
