import { Redis } from 'ioredis';
import { loadKeys } from '@koovela/platform-config';
import { redisSnapshotSource, ServerFlags } from '@koovela/platform-flags';
import { createLogger } from '@koovela/platform-logger';
import type { Enabled } from '../release-flag.ts';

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
    log.warn({ err }, 'flags indisponíveis; anotações de atendimento seguem desligadas');
  }
}

/** Flag de liberação da spec 020 (`engagement.care_notes`), lida do snapshot no Redis; falha fechada (`false`). */
export async function careNotesEnabled(): Promise<Enabled> {
  await (firstLoad ??= start());
  return (tenantId) => flags?.isEnabled('engagement.care_notes', { tenantId }) ?? false;
}
