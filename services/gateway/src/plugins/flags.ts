import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ServerFlags } from '@koovela/platform-flags';
import type { SlugTarget } from './tenant-resolution.ts';

/**
 * `GET /v1/flags` (spec 004, T036; REQ-FLG-004; research R10): flags de cliente já avaliadas para o
 * contexto, com `ETag`. O tenant vem da página de estabelecimento (`?slug=`, pela projeção da borda) ou
 * da credencial da equipe; sem nenhum dos dois, a regra global. Qualquer `tenant_id` mandado pelo
 * cliente é ignorado.
 */
export interface FlagsRouteOptions {
  readonly flags: ServerFlags;
  readonly lookupSlug: (slug: string) => Promise<SlugTarget | undefined>;
}

export async function flagsRoute(app: FastifyInstance, opts: FlagsRouteOptions): Promise<void> {
  app.get<{ Querystring: { slug?: string } }>('/v1/flags', async (req, reply) => {
    let tenantId: string | null = null;
    const slug = typeof req.query.slug === 'string' && /^[a-z0-9-]{1,63}$/.test(req.query.slug) ? req.query.slug : undefined;
    if (slug) {
      const target = await opts.lookupSlug(slug).catch(() => undefined);
      tenantId = target?.state === 'active' ? target.tenant_id : null;
    } else if (req.actor && (req.actor.kind === 'staff' || req.actor.kind === 'support')) {
      tenantId = req.actor.tenant_id ?? null;
    }
    const flags = opts.flags.evaluateAll({ tenantId }, { clientOnly: true });
    const version = opts.flags.version ?? 'safe';
    const etag = `"${createHash('sha256').update(JSON.stringify([version, tenantId, flags])).digest('hex').slice(0, 24)}"`;
    void reply.header('etag', etag).header('cache-control', 'private, no-cache').header('vary', 'Authorization, Cookie');
    if (req.headers['if-none-match'] === etag) return reply.status(304).send();
    return { version, flags };
  });
}
