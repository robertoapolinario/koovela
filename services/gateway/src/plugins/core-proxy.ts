import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import { currentContext } from '@koovela/platform-tenant-context';

/**
 * Repasse das rotas públicas do `identity` ao `core` (spec 003, T030): `/v1/auth/*` e
 * `/v1/webhooks/*`. O gateway define o IP do cliente (`X-Koovela-Client-Ip`, de `Cf-Connecting-Ip`
 * ou do socket) e descarta o que o cliente mandar nesse cabeçalho e em `X-Koovela-Actor`: escopo e
 * identidade nunca vêm do cliente (REQ-IDN-040). Cookies e CSRF da web ficam com cookies-csrf.ts, que
 * age sobre esta resposta.
 */
export interface CoreProxyOptions {
  readonly coreUrl: string;
  readonly prefixes?: readonly string[];
  /** Testes: o `fetch` até o core. */
  readonly fetch?: typeof fetch;
}

export const CLIENT_IP_HEADER = 'x-koovela-client-ip';
const FORWARD_REQ = ['content-type', 'accept', 'idempotency-key', 'x-koovela-webhook-secret', 'cf-ipcountry'] as const;
const FORWARD_RES = ['content-type', 'cache-control', 'retry-after'] as const;
const DEFAULT_PREFIXES = ['/v1/auth/', '/v1/webhooks/'];

export function coreProxy(app: FastifyInstance, opts: CoreProxyOptions): void {
  const doFetch = opts.fetch ?? fetch;
  const handler = async (req: FastifyRequest, reply: FastifyReply) => {
    const headers: Record<string, string> = { [CLIENT_IP_HEADER]: String(req.headers['cf-connecting-ip'] ?? req.ip), 'x-request-id': req.id };
    const ctx = currentContext();
    if (ctx?.correlation_id) headers[CORRELATION_HEADER] = ctx.correlation_id;
    for (const h of FORWARD_REQ) {
      const v = req.headers[h];
      if (typeof v === 'string') headers[h] = v;
    }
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
