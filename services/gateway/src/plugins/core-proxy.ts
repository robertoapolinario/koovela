import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { currentContext } from '@koovela/platform-tenant-context';
import type { Authorize } from './authz.ts';

/**
 * Repasse ao `core` (spec 003, T030/T036): `/v1/auth/*`, `/v1/webhooks/*` e as rotas do consumidor
 * (`/v1/consumer/*`, `/v1/me/*`). Com credencial válida, o ator resolvido pelo authn vai em
 * `X-Koovela-Actor` junto com a credencial do gateway (`GATEWAY_SERVICE_TOKEN`), única forma de o
 * `core` aceitar o ator. O gateway define o IP do cliente (`X-Koovela-Client-Ip`, de `Cf-Connecting-Ip`
 * ou do socket) e descarta o que o cliente mandar nesse cabeçalho e em `X-Koovela-Actor`: escopo e
 * identidade nunca vêm do cliente (REQ-IDN-040). Cookies e CSRF da web ficam com cookies-csrf.ts, que
 * age sobre esta resposta.
 */
export interface CoreProxyOptions {
  readonly coreUrl: string;
  readonly prefixes?: readonly string[];
  readonly gatewayToken?: string | undefined;
  /** Autorização pela matriz antes de repassar (T043). */
  readonly authorize?: Authorize;
  /** Testes: o `fetch` até o core. */
  readonly fetch?: typeof fetch;
}

export const CLIENT_IP_HEADER = 'x-koovela-client-ip';
const FORWARD_REQ = ['content-type', 'accept', 'idempotency-key', 'x-koovela-webhook-secret', 'cf-ipcountry'] as const;
const FORWARD_RES = ['content-type', 'cache-control', 'retry-after'] as const;
const DEFAULT_PREFIXES = ['/v1/auth/', '/v1/webhooks/', '/v1/consumer/', '/v1/me/', '/v1/tenant/', '/v1/public/', '/v1/invitations/', '/v1/admin/support-sessions', '/v1/admin/platform-admins', '/v1/admin/audit', '/v1/admin/flags'];

export function coreProxy(app: FastifyInstance, opts: CoreProxyOptions): void {
  const doFetch = opts.fetch ?? fetch;
  const handler = async (req: FastifyRequest, reply: FastifyReply) => {
    if (opts.authorize) await opts.authorize(req);
    const headers: Record<string, string> = { [CLIENT_IP_HEADER]: String(req.headers['cf-connecting-ip'] ?? req.ip), 'x-request-id': req.id };
    const ctx = currentContext();
    if (ctx?.correlation_id) headers[CORRELATION_HEADER] = ctx.correlation_id;
    for (const h of FORWARD_REQ) {
      const v = req.headers[h];
      if (typeof v === 'string') headers[h] = v;
    }
    if (opts.gatewayToken) headers[GATEWAY_TOKEN_HEADER] = opts.gatewayToken;
    if (req.actor) headers[ACTOR_HEADER] = encodeActor(req.actor);
    if (req.authzRoles?.length) headers[ROLES_HEADER] = req.authzRoles.join(',');
    // Tenant decidido na borda (tenant-resolution.ts); nunca o do cliente.
    if (req.tenantId) headers[TENANT_HEADER] = req.tenantId;
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && req.body !== undefined;
    if (hasBody) headers['content-type'] = 'application/json';
    const res = await doFetch(new URL(req.url, opts.coreUrl), { method: req.method, headers, ...(hasBody ? { body: JSON.stringify(req.body) } : {}) });
    for (const h of FORWARD_RES) {
      const v = res.headers.get(h);
      if (v) void reply.header(h, v);
    }
    void reply.status(res.status);
    if (res.status === 204) return reply.send();
    // Texto (não Buffer): o cookies-csrf.ts troca os tokens do corpo por cookies na resposta da web.
    return reply.send(await res.text());
  };
  for (const prefix of opts.prefixes ?? DEFAULT_PREFIXES) {
    app.route({ method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], url: `${prefix}*`, handler });
  }
}
