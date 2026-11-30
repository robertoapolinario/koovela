import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { AppError } from '@koovela/platform-errors';
import { GATEWAY_TOKEN_HEADER, redisKey, runWithTenant, TENANT_HEADER } from '@koovela/platform-tenancy';

/**
 * Portão dos termos (spec 005, T063; REQ-NEG-061; research R12): com uma versão nova dos termos ou da
 * política em vigor e ainda não aceita, qualquer rota do painel (`/v1/tenant/*`) responde
 * `tenancy.terms_acceptance_required`, exceto a de termos. O estado vem do `tenancy` pela rota interna
 * e fica 60 s no Redis por tenant (`t:{tenant}:terms`); o aceite apaga a chave. Sessão de suporte passa.
 */
export const TERMS_CACHE_SECONDS = 60;
export type TermsGate = (req: FastifyRequest) => Promise<void>;

export function termsGate(deps: { readonly coreUrl: string; readonly gatewayToken?: string | undefined; readonly redis?: Pick<Redis, 'get' | 'set'> | undefined; readonly fetch?: typeof fetch }): TermsGate {
  const f = deps.fetch ?? fetch;
  return async (req) => {
    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith('/v1/tenant/') || path.startsWith('/v1/tenant/terms')) return;
    if (!req.actor || req.actor.kind !== 'staff' || !req.tenantId) return;
    const tenant = req.tenantId;
    let pending = await runWithTenant(tenant, () => deps.redis?.get(redisKey('terms')).catch(() => null));
    if (pending === null || pending === undefined) {
      const res = await f(new URL('/v1/internal/tenancy/terms-status', deps.coreUrl), { headers: { [TENANT_HEADER]: tenant, ...(deps.gatewayToken ? { [GATEWAY_TOKEN_HEADER]: deps.gatewayToken } : {}) } }).catch(() => undefined);
      // Sem resposta do tenancy, não bloqueia o painel (o aceite continua exigido na próxima consulta).
      if (!res?.ok) return;
      pending = ((await res.json()) as { pending?: boolean }).pending ? '1' : '0';
      const value = pending;
      await runWithTenant(tenant, () => deps.redis?.set(redisKey('terms'), value, 'EX', TERMS_CACHE_SECONDS).catch(() => undefined));
    }
    if (pending === '1') throw new AppError('tenancy.terms_acceptance_required', 403);
  };
}
