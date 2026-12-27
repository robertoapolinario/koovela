import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { AppError } from '@koovela/platform-errors';
import { runWithTenant, TENANT_HEADER } from '@koovela/platform-tenancy';

/**
 * Tenant decidido uma única vez, na borda (spec 003, T060; research R6; REQ-IDN-040/041):
 *   - equipe e suporte → o tenant ativo da credencial (`tid`);
 *   - rotas públicas e do consumidor dirigidas a um estabelecimento (`/v1/public/{slug}/…`,
 *     `/v1/consumer/businesses/{slug}/…`) → o slug, resolvido pela projeção
 *     `koovela_projections.tenancy_business_slug` (cache de 5 min); slug desconhecido ou bloqueado → 404;
 *   - qualquer `X-Tenant-Id` mandado pelo cliente é descartado na entrada; `tenant_id` em corpo ou
 *     query nunca decide escopo (o `core` só confia no tenant que o gateway repassa).
 * O tenant vai para `request.tenantId` e para o `TenantContext` da 002 durante o handler.
 */
export interface SlugTarget {
  readonly tenant_id: string;
  readonly state: 'reserved' | 'active' | 'redirect' | 'blocked';
  /** Slug atual quando `redirect` (spec 005, T018; REQ-NEG-042: 301 para sempre). */
  readonly redirect_to?: string | null;
}

export interface TenantResolutionOptions {
  readonly lookupSlug: (slug: string) => Promise<SlugTarget | undefined>;
}

declare module 'fastify' {
  interface FastifyRequest {
    tenantId: string | null;
  }
}

/** Descadastro de ofertas (spec 014, D60): o link assinado diz o tenant; ali não há slug. */
const NO_SLUG = /^\/v1\/public\/offer-optins\/unsubscribe\//;
const SLUG_ROUTES = [/^\/v1\/public\/([a-z0-9-]{1,63})(?:\/|$)/, /^\/v1\/consumer\/businesses\/([a-z0-9-]{1,63})(?:\/|$)/];

export function slugOf(url: string): string | undefined {
  const path = url.split('?')[0] ?? '';
  if (NO_SLUG.test(path)) return undefined;
  for (const re of SLUG_ROUTES) {
    const m = re.exec(path);
    if (m?.[1]) return m[1];
  }
  return undefined;
}

export const tenantResolutionPlugin = fp(
  async (app: FastifyInstance, opts: TenantResolutionOptions) => {
    app.decorateRequest('tenantId', null);
    // Antes de tudo: o tenant nunca vem do cliente.
    app.addHook('onRequest', async (req) => {
      delete req.headers[TENANT_HEADER];
    });
    // Depois do authn (o ator já está em `request.actor`).
    app.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
      const slug = slugOf(req.url);
      if (slug) {
        const target = await opts.lookupSlug(slug);
        // Slug trocado pelo Suporte: 301 permanente para o atual, preservando o resto do caminho e a query.
        if (target?.state === 'redirect' && target.redirect_to) {
          const location = req.url.replace(`/${slug}`, `/${target.redirect_to}`);
          return reply.code(301).header('location', location).header('cache-control', 'public, max-age=86400').send();
        }
        if (!target || target.state !== 'active') throw new AppError('platform.not_found', 404);
        req.tenantId = target.tenant_id;
        return;
      }
      if (req.actor && (req.actor.kind === 'staff' || req.actor.kind === 'support') && req.actor.tenant_id) req.tenantId = req.actor.tenant_id;
    });
    app.addHook('preHandler', (req, _reply, done) => {
      if (req.tenantId) runWithTenant(req.tenantId, done);
      else done();
    });
  },
  { name: 'koovela-tenant-resolution', fastify: '5.x', dependencies: ['koovela-authn'] },
);
