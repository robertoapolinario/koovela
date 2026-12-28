import { generateKeyPairSync } from 'node:crypto';
import { exportJWK, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { AUDIENCE, ISSUER, type AuthzContext } from '@koovela/platform-authz';
import { GRANTS_HEADER, trustedGrants } from '@koovela/platform-tenancy';
import { buildGateway } from '../app.ts';
import { authorizer } from './authz.ts';

// Spec 020: a permissão que o Proprietário deu ao Gerente chega ao domínio pelo gateway, e só por ele.
const GATEWAY_TOKEN = 'g'.repeat(40);
const TENANT = '0190f0a1-0000-7000-8000-00000000000a';
const OTHER = '0190f0a1-0000-7000-8000-00000000000b';
const ACCOUNT = '0190f0a1-0000-7000-8000-0000000000c1';
const BRANCH = '0190f0a1-0000-7000-8000-0000000000e1';
const URL_NOTES = `/v1/tenant/consumers/${ACCOUNT}/care-notes`;
const keys = generateKeyPairSync('ed25519');

async function send(url: string, roles: AuthzContext['roles'], headers: Record<string, string> = {}) {
  const seen: Record<string, string>[] = [];
  const now = Math.floor(Date.now() / 1000);
  const jwt = await new SignJWT({ sid: '0190f0a1-0000-7000-8000-0000000000d1', kind: 'staff', tid: TENANT, auth_time: now })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'k' })
    .setSubject(ACCOUNT)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(now + 900)
    .sign(keys.privateKey);
  const app = await buildGateway({
    version: 't',
    corsAllowedOrigins: [],
    probes: [],
    rateLimit: { max: 1000, windowSeconds: 60 },
    authn: { jwks: async () => ({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: 'k' }] }), revoked: { exists: async () => 0 } },
    core: {
      coreUrl: 'http://core:3000',
      gatewayToken: GATEWAY_TOKEN,
      authorize: authorizer({ context: async () => ({ subject_id: ACCOUNT, tenant_id: TENANT, roles }), record: async () => undefined }),
      fetch: (async (_url: URL | string, init: RequestInit = {}) => {
        seen.push(init.headers as Record<string, string>);
        return new Response('{"items":[]}', { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    },
  });
  const res = await app.inject({ url, headers: { authorization: `Bearer ${jwt}`, ...headers } });
  await app.close();
  return { status: res.statusCode, seen };
}
const manager = (tenant_id: string, grants?: string[]): AuthzContext['roles'][number] => ({ role: 'manager', tenant_id, branch_scope: [BRANCH], ...(grants ? { grants } : {}) });

describe('permissões concedidas chegam ao domínio', () => {
  it('Gerente com a permissão lê, e o domínio a recebe', async () => {
    const { status, seen } = await send(URL_NOTES, [manager(TENANT, ['manager.care_note.read'])]);
    expect(status).toBe(200);
    expect(trustedGrants(seen[0]!, GATEWAY_TOKEN)).toEqual(['manager.care_note.read']);
  });

  it('Gerente sem a permissão é recusado, mesmo declarando-a no cabeçalho', async () => {
    const { status, seen } = await send(URL_NOTES, [manager(TENANT)], { [GRANTS_HEADER]: 'manager.care_note.read' });
    expect(status).toBe(403);
    expect(seen).toHaveLength(0);
  });

  it('o cabeçalho do cliente e a permissão de outro negócio não chegam ao domínio', async () => {
    const { status, seen } = await send('/v1/tenant/consumers', [manager(TENANT), manager(OTHER, ['manager.care_note.read'])], { [GRANTS_HEADER]: 'manager.care_note.read' });
    expect(status).toBe(200);
    expect(seen[0]![GRANTS_HEADER]).toBeUndefined();
  });
});
