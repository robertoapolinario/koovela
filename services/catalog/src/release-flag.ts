import { loadKeys } from '@koovela/platform-config';
import { redisSnapshotSource, ServerFlags } from '@koovela/platform-flags';
import { sharedRedis } from './redis.ts';

/**
 * Flag de liberação `catalog.enabled` (T003/T051; REQ-FLG-012): avaliada pelo snapshot no Redis,
 * por tenant. Até o snapshot chegar, vale o valor seguro (`false`).
 */
export function releaseFromSnapshot(): (ctx: { readonly tenantId?: string | undefined }) => boolean {
  let flags: ServerFlags | undefined;
  void sharedRedis()
    .then((redis) => {
      flags = new ServerFlags(redisSnapshotSource(redis as never, String(loadKeys(['KOOVELA_ENV']).KOOVELA_ENV)), { pollMs: 30_000 });
      flags.start();
    })
    .catch(() => undefined);
  return (ctx) => flags?.isEnabled('catalog.enabled', ctx.tenantId ? { tenantId: ctx.tenantId } : {}) ?? false;
}
