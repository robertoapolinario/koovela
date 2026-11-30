import { loadKeys } from '@koovela/platform-config';
import { redisSnapshotSource, ServerFlags } from '@koovela/platform-flags';
import { sharedRedis } from './redis.ts';

/**
 * Flag de liberação da spec 005 (T068; REQ-FLG-012; CONST 9.4): `tenancy.business_onboarding`,
 * avaliada no servidor pelo mesmo snapshot do Redis que a borda usa (spec 004), por tenant. Até o
 * snapshot chegar, vale o valor seguro (desligada).
 */
export function releaseFromSnapshot(): (ctx: { readonly tenantId?: string | undefined }) => boolean {
  let flags: ServerFlags | undefined;
  void sharedRedis()
    .then((redis) => {
      flags = new ServerFlags(redisSnapshotSource(redis as never, String(loadKeys(['KOOVELA_ENV']).KOOVELA_ENV)), { pollMs: 30_000 });
      flags.start();
    })
    .catch(() => undefined);
  return (ctx) => flags?.isEnabled('tenancy.business_onboarding', ctx.tenantId ? { tenantId: ctx.tenantId } : {}) ?? false;
}
