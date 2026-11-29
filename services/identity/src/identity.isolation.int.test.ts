import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authorizer, buildGateway, coreAuthzDeps } from '@koovela/gateway';
import { newId } from '@koovela/platform-outbox';
import { runWithContext } from '@koovela/platform-tenant-context';
import { trustedTenant } from '@koovela/platform-tenancy';
import { assertIsolation, credentialIssuer, isolationCases, isolationTenants, runIsolationMatrix } from '@koovela/testing-isolation';
import { startIdentity, type IdentityEnv } from './__tests__/identity-env.ts';
import { addMember, createStaff } from './__tests__/staff-fixtures.ts';
import { registerIdentityIsolationCases } from './isolation.cases.ts';
import { identityPlugin } from './plugin.ts';
import { createInvitation } from './team/invitations.ts';

/**
 * Suíte de isolamento do `identity` com credenciais reais (spec 003, T059/T062; REQ-IDN-042,
 * SC-004): gateway (authn, tenant na borda, autorização) → core (plugin do identity) → MySQL real.
 */
const GW = 'g'.repeat(40);
let env: IdentityEnv;
let core: FastifyInstance;
let gateway: FastifyInstance;
const issuer = credentialIssuer();
const owners = new Map<string, string>();
/** Registros que o gateway manda à trilha (negações de ações auditadas; spec 004). */
const gatewayAudit: { action: string; result: string }[] = [];

/** `fetch` do gateway até o core, sem rede: `inject` no app do core. */
const injectFetch = (app: FastifyInstance) =>
  (async (url: URL | string, init: RequestInit = {}) => {
    const u = new URL(String(url));
    const r = await app.inject({ method: (init.method ?? 'GET') as 'GET', url: u.pathname + u.search, headers: init.headers as Record<string, string>, ...(init.body ? { payload: String(init.body) } : {}) });
    return new Response(r.statusCode === 204 ? null : r.body, { status: r.statusCode, headers: { 'content-type': String(r.headers['content-type'] ?? 'application/json') } });
  }) as typeof fetch;

async function call(token: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  const r = await gateway.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload: payload as Record<string, unknown> } : {}) });
  return { status: r.statusCode, body: r.body ? (JSON.parse(r.body) as unknown) : undefined };
}

beforeAll(async () => {
  env = await startIdentity();
  core = Fastify({ genReqId: () => newId() });
  core.addHook('onRequest', (req, _reply, done) => {
    const tenant = trustedTenant(req.headers, GW);
    runWithContext({ request_id: req.id, correlation_id: newId(), ...(tenant ? { tenant_id: tenant } : {}) }, done);
  });
  await core.register(identityPlugin, { db: env.db, crypto: env.crypto, signingKeys: [env.key], revoked: env.revoked, gatewayToken: GW, webhookSecret: 'w'.repeat(20), serviceToken: 's'.repeat(40), dropCache: async () => undefined, breached: async () => false });
  // Receptor da trilha no lugar do `backoffice` (spec 004): o gateway registra a negação antes de responder.
  core.post('/v1/internal/backoffice/audit/records', async (req, reply) => {
    gatewayAudit.push(req.body as { action: string; result: string });
    return reply.code(202).send();
  });
  const f = injectFetch(core);
  gateway = await buildGateway({
    version: 'isolation',
    corsAllowedOrigins: [],
    probes: [],
    rateLimit: { max: 10_000, windowSeconds: 60 },
    authn: { jwks: () => issuer.jwks(), revoked: env.revoked },
    tenants: { lookupSlug: async () => undefined },
    core: { coreUrl: 'http://core', fetch: f, gatewayToken: GW, authorize: authorizer(coreAuthzDeps({ coreUrl: 'http://core', gatewayToken: GW, fetch: f })) },
  });
  // Um Proprietário de verdade (pessoa, conta e vínculo) em cada tenant de isolamento.
  const { a, b } = isolationTenants();
  for (const t of [a, b]) {
    const s = await createStaff(env);
    await addMember(env, s.person, t.tenant_id, 'owner');
    owners.set(t.tenant_id, s.account);
  }
  const deps = { db: env.db, crypto: env.crypto, breached: async () => false };
  registerIdentityIsolationCases({
    asOwnerOf: async (tenantId, method, url, payload) => call((await issuer.issue({ kind: 'staff', subject_id: owners.get(tenantId) as string, tenant_id: tenantId })).token, method, url, payload),
    seedMember: async (tenantId) => {
      const s = await createStaff(env);
      return { membership_id: await addMember(env, s.person, tenantId, 'professional'), display_name: 'Pessoa Sintética' };
    },
    seedInvitation: async (tenantId) => (await createInvitation(deps, { tenantId, email: `${newId()}@sintetico.test`, role: 'professional', invitedBy: owners.get(tenantId) as string })).invitation_id,
  });
});
afterAll(async () => {
  await gateway?.close();
  await core?.close();
  await env?.stop();
});

describe('isolamento do identity com credenciais reais', () => {
  it('equipe do tenant A → vínculos, convites e lista do tenant B = não encontrado', async () => {
    expect(isolationCases().filter((c) => c.domain === 'identity')).toHaveLength(5);
    const results = await runIsolationMatrix();
    console.table(results);
    assertIsolation(results);
  });

  it('consumidor não alcança o painel; Gestão sem sessão de suporte também não', async () => {
    const { a } = isolationTenants();
    const consumer = await issuer.issue({ kind: 'consumer', subject_id: newId() });
    expect((await call(consumer.token, 'GET', '/v1/tenant/team')).status).toBe(403);
    const admin = await createStaff(env, { kind: 'platform_admin' });
    await env.db.insertInto('identity_platform_admin_profile').values({ account_id: Buffer.from(admin.account.replace(/-/g, ''), 'hex'), profile: 'support', support_level: 'n1', created_by: Buffer.alloc(16), state: 'active' }).execute();
    // Mesmo com um `tid` no token, sem sessão de suporte a Gestão não vê dado de tenant.
    const support = await issuer.issue({ kind: 'platform_admin', subject_id: admin.account, tenant_id: a.tenant_id });
    const r = await call(support.token, 'GET', '/v1/tenant/team');
    expect([403, 404]).toContain(r.status);
  });

  it('mesma pessoa como consumidora e como equipe: nenhuma credencial alcança a outra área', async () => {
    const { a } = isolationTenants();
    const staffToken = (await issuer.issue({ kind: 'staff', subject_id: owners.get(a.tenant_id) as string, tenant_id: a.tenant_id })).token;
    expect((await call(staffToken, 'GET', '/v1/consumer/me')).status).toBe(403);
    const consumerToken = (await issuer.issue({ kind: 'consumer', subject_id: newId() })).token;
    expect((await call(consumerToken, 'DELETE', `/v1/tenant/team/members/${newId()}`)).status).toBe(403);
    expect(gatewayAudit.at(-1)).toMatchObject({ result: 'denied' });
  });

  it('tenant_id mandado pelo cliente não muda o escopo', async () => {
    const { a, b } = isolationTenants();
    const token = (await issuer.issue({ kind: 'staff', subject_id: owners.get(a.tenant_id) as string, tenant_id: a.tenant_id })).token;
    const r = await gateway.inject({ method: 'GET', url: `/v1/tenant/team?tenant_id=${b.tenant_id}`, headers: { authorization: `Bearer ${token}`, 'x-tenant-id': b.tenant_id } });
    expect(r.statusCode).toBe(200);
    const ownerB = owners.get(b.tenant_id);
    expect(JSON.stringify(r.json())).not.toContain(ownerB as string);
  });
});
