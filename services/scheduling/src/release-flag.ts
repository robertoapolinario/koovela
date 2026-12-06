import { loadKeys } from '@koovela/platform-config';
import { redisSnapshotSource, ServerFlags } from '@koovela/platform-flags';
import { sharedRedis } from './redis.ts';

/**
 * Flag de liberação da spec 008 (`scheduling.engine`), avaliada no servidor a partir do mesmo
 * snapshot no Redis que a borda usa (T004/T053). Até o snapshot chegar, vale `false` (segura).
 */
export function releaseFromSnapshot(): (ctx: { readonly tenantId?: string | undefined }) => boolean {
  let flags: ServerFlags | undefined;
  void sharedRedis()
    .then((redis) => {
      flags = new ServerFlags(redisSnapshotSource(redis as never, String(loadKeys(['KOOVELA_ENV']).KOOVELA_ENV)), { pollMs: 30_000 });
      flags.start();
    })
    .catch(() => undefined);
  return (ctx) => flags?.isEnabled('scheduling.engine', ctx.tenantId ? { tenantId: ctx.tenantId } : {}) ?? false;
}
