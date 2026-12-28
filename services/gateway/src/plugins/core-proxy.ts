import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, GRANTS_HEADER, PERSON_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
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
  /** Termos novos sem aceite bloqueiam o painel (spec 005, T063). */
  readonly termsGate?: (req: FastifyRequest) => Promise<void>;
  /** Testes: o `fetch` até o core. */
  readonly fetch?: typeof fetch;
}

export const CLIENT_IP_HEADER = 'x-koovela-client-ip';
/** Limite do User-Agent repassado ao core (spec 020): truncado e nunca registrado em log. */
export const USER_AGENT_MAX_LEN = 256;
const FORWARD_REQ = ['content-type', 'accept', 'idempotency-key', 'if-match', 'if-none-match', 'last-event-id', 'x-koovela-webhook-secret', 'x-psp-signature', 'cf-ipcountry'] as const;
const FORWARD_RES = ['content-type', 'cache-control', 'etag', 'retry-after', 'location', 'content-disposition', 'x-robots-tag'] as const;
/** Upload de imagem do painel (spec 005, REQ-NEG-056): o corpo multipart segue cru, até 6 MB. */
export const MULTIPART_LIMIT = 6 * 1024 * 1024;
/** Foto de anotação (spec 020, REQ-ANO-011): até 5 MB, que em base64 dentro do JSON passam de 1 MiB, o limite padrão. */
export const CARE_PHOTO_LIMIT = 7.5 * 1024 * 1024;
const CARE_PHOTO_ROUTE = '/v1/tenant/appointments/:appointment_id/care-note-photos';
const DEFAULT_PREFIXES = ['/v1/auth/', '/v1/webhooks/', '/v1/consumer/', '/v1/me/', '/v1/pro/', '/v1/tenant/', '/v1/series/', '/v1/public/', '/v1/invitations/', '/v1/admin/me', '/v1/admin/support-sessions', '/v1/admin/platform-admins', '/v1/admin/audit', '/v1/admin/flags', '/v1/onboarding/', '/v1/slugs/', '/v1/verticals', '/v1/cep/', '/v1/admin/slugs', '/v1/admin/settings/', '/v1/admin/catalog', '/v1/admin/payments/', '/v1/admin/reviews/', '/v1/admin/notification/', '/v1/admin/idle-limits', '/v1/ops/scheduling/fee-forms', '/v1/a/', '/v1/unsubscribe/'];

export function coreProxy(app: FastifyInstance, opts: CoreProxyOptions): void {
  const doFetch = opts.fetch ?? fetch;
  if (!app.hasContentTypeParser('multipart/form-data')) app.addContentTypeParser('multipart/form-data', { parseAs: 'buffer', bodyLimit: MULTIPART_LIMIT }, (_req, body, done) => done(null, body));
  const handler = async (req: FastifyRequest, reply: FastifyReply) => {
    if (opts.authorize) await opts.authorize(req);
    if (opts.termsGate) await opts.termsGate(req);
    const headers: Record<string, string> = { [CLIENT_IP_HEADER]: String(req.headers['cf-connecting-ip'] ?? req.ip), 'x-request-id': req.id };
    const ctx = currentContext();
    if (ctx?.correlation_id) headers[CORRELATION_HEADER] = ctx.correlation_id;
    for (const h of FORWARD_REQ) {
      const v = req.headers[h];
      if (typeof v === 'string') headers[h] = v;
    }
    const ua = req.headers['user-agent'];
    if (typeof ua === 'string' && ua.length > 0) headers['user-agent'] = ua.slice(0, USER_AGENT_MAX_LEN);
    if (opts.gatewayToken) headers[GATEWAY_TOKEN_HEADER] = opts.gatewayToken;
    if (req.actor) headers[ACTOR_HEADER] = encodeActor(req.actor);
    if (req.authzRoles?.length) headers[ROLES_HEADER] = req.authzRoles.join(',');
    if (req.authzGrants?.length) headers[GRANTS_HEADER] = req.authzGrants.join(',');
    if (req.authzPersonId) headers[PERSON_HEADER] = req.authzPersonId;
    if (req.authzBranchScope) headers[BRANCH_SCOPE_HEADER] = req.authzBranchScope.join(',');
    // Tenant decidido na borda (tenant-resolution.ts); nunca o do cliente.
    if (req.tenantId) headers[TENANT_HEADER] = req.tenantId;
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && req.body !== undefined;
    const raw = Buffer.isBuffer(req.body);
    if (hasBody && !raw) headers['content-type'] = 'application/json';
    const body = hasBody ? (raw ? (req.body as Buffer) : JSON.stringify(req.body)) : undefined;
    // Sem seguir redirecionamento: o 301 do slug antigo e da filial encerrada vai ao cliente (spec 005).
    const res = await doFetch(new URL(req.url, opts.coreUrl), { method: req.method, headers, redirect: 'manual', ...(body !== undefined ? { body } : {}) });
    for (const h of FORWARD_RES) {
      const v = res.headers.get(h);
      if (v) void reply.header(h, v);
    }
    void reply.status(res.status);
    if (res.status === 204) return reply.send();
    const type = res.headers.get('content-type') ?? '';
    if (type.startsWith('text/event-stream') && res.body) {
      return reply.send(Readable.fromWeb(res.body as never));
    }
    // Binário (PDF do QR, .ics) segue como Buffer; o resto como texto: o cookies-csrf.ts troca os tokens do
    // corpo por cookies na resposta da web.
    if (/^(application\/pdf|image\/|application\/octet-stream|text\/calendar)/.test(type)) return reply.send(Buffer.from(await res.arrayBuffer()));
    return reply.send(await res.text());
  };
  for (const prefix of opts.prefixes ?? DEFAULT_PREFIXES) {
    app.route({ method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], url: `${prefix}*`, handler });
  }
  if ((opts.prefixes ?? DEFAULT_PREFIXES).includes('/v1/tenant/')) app.route({ method: 'POST', url: CARE_PHOTO_ROUTE, bodyLimit: CARE_PHOTO_LIMIT, handler });
}
