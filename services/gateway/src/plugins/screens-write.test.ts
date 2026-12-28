import { generateKeyPairSync } from 'node:crypto';
import { exportJWK, SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUDIENCE, ISSUER, type AuthzContext } from '@koovela/platform-authz';
import { configureSdk } from '../../../../packages/sdk/src/http.ts';
import * as notifications from '../../../../packages/sdk/src/notifications.ts';
import { buildGateway } from '../app.ts';
import { authorizer } from './authz.ts';

// As telas salvam com a sessão em cookie: o SDK devolve o CSRF, e o gateway entrega a pessoa ao domínio.
const API = 'https://api.koovela.com';
const WEB = 'https://painel.koovela.com';
const GATEWAY_TOKEN = 'g'.repeat(40);
const CSRF = 'c'.repeat(32);
const TENANT = '0190f0a1-0000-7000-8000-00000000000a';
const ACCOUNT = '0190f0a1-0000-7000-8000-0000000000c1';
const PERSON = '0190f0a1-0000-7000-8000-0000000000b1';
const keys = generateKeyPairSync('ed25519');

type Kind = 'staff' | 'consumer';
async function world(kind: Kind, roles: AuthzContext['roles']) {
  const seen: { route: string; headers: Record<string, string>; body: unknown }[] = [];
  const now = Math.floor(Date.now() / 1000);
  const jwt = await new SignJWT({ sid: '0190f0a1-0000-7000-8000-0000000000d1', kind, ...(kind === 'staff' ? { tid: TENANT } : {}), auth_time: now })
    .setProtectedHeader({ alg: 'EdDSA', kid: 'k' })
    .setSubject(ACCOUNT)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(now)
    .setExpirationTime(now + 900)
    .sign(keys.privateKey);
  const app = await buildGateway({
    version: 't',
    corsAllowedOrigins: [WEB],
    probes: [],
    rateLimit: { max: 1000, windowSeconds: 60 },
    authn: { jwks: async () => ({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: 'k' }] }), revoked: { exists: async () => 0 } },
    core: {
      coreUrl: 'http://core:3000',
      gatewayToken: GATEWAY_TOKEN,
      authorize: authorizer({ context: async () => ({ subject_id: kind === 'staff' ? PERSON : ACCOUNT, ...(kind === 'staff' ? { tenant_id: TENANT } : {}), roles }), record: async () => undefined }),
      fetch: (async (url: URL | string, init: RequestInit = {}) => {
        seen.push({ route: `${init.method} ${new URL(String(url)).pathname}`, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined });
        return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    },
  });
  // O navegador: cookies só vão com `credentials: 'include'`, e a página lê apenas o `kv_csrf`.
  vi.stubGlobal('document', { cookie: `kv_csrf=${CSRF}` });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const r = await app.inject({
      method: init.method as 'GET',
      url: url.replace(API, ''),
      headers: { origin: WEB, host: 'api.koovela.com', ...(init.headers as Record<string, string>) },
      ...(init.credentials === 'include' ? { cookies: { kv_at: jwt, kv_csrf: CSRF } } : {}),
      ...(init.body ? { payload: String(init.body) } : {}),
    });
    return new Response(r.statusCode === 204 ? null : r.body, { status: r.statusCode, headers: { 'content-type': String(r.headers['content-type']) } });
  });
  configureSdk({ baseUrl: API, web: true });
  return { app, seen, cookies: { kv_at: jwt, kv_csrf: CSRF } };
}
afterEach(() => vi.unstubAllGlobals());

const PREFS = { new_booking_push: false, changes_push: true, attendance_push: true, security_alerts: true } as const;
const professional: AuthzContext['roles'] = [{ role: 'professional', tenant_id: TENANT }];

describe('escrita das telas com a sessão em cookie', () => {
  it('o colaborador salva as preferências, e o domínio recebe a pessoa junto da conta', async () => {
    const { app, seen, cookies } = await world('staff', professional);
    expect(await notifications.saveStaffPreferences(PREFS)).toMatchObject({ status: 200 });
    expect(seen).toMatchObject([{ route: 'PUT /v1/pro/notification-preferences', body: PREFS, headers: { 'x-koovela-person': PERSON } }]);
    const actor = JSON.parse(Buffer.from(seen[0]!.headers['x-koovela-actor']!, 'base64url').toString()) as { subject_id: string };
    expect(actor.subject_id).toBe(ACCOUNT);

    // Como as telas faziam: sem o cabeçalho, a proteção do gateway segue recusando.
    const bare = await app.inject({ method: 'PUT', url: '/v1/pro/notification-preferences', headers: { origin: WEB }, cookies, payload: PREFS });
    expect(bare.statusCode).toBe(403);
    expect(bare.json()).toMatchObject({ code: 'identity.csrf_failed' });
    expect(seen).toHaveLength(1);
  });

  it('a pessoa informada pelo cliente é descartada', async () => {
    const { app, seen, cookies } = await world('staff', professional);
    await app.inject({ url: '/v1/pro/notification-preferences', cookies, headers: { 'x-koovela-person': TENANT } });
    expect(seen[0]?.headers['x-koovela-person']).toBe(PERSON);
    const consumer = await world('consumer', [{ role: 'consumer' }]);
    await consumer.app.inject({ url: '/v1/consumer/me', cookies: consumer.cookies, headers: { 'x-koovela-person': TENANT } });
    expect(consumer.seen).toHaveLength(1);
    expect(consumer.seen[0]?.headers['x-koovela-person']).toBeUndefined();
  });

  it('o Proprietário salva os lembretes do negócio; o Colaborador, não', async () => {
    const settings = { reminders_minutes_before: [1440], quiet_hours: { start: '21:00', end: '08:00' }, short_note: null, discreet_service_ids: [] };
    const owner = await world('staff', [{ role: 'owner', tenant_id: TENANT }]);
    expect(await notifications.saveNotificationSettings(settings)).toMatchObject({ status: 200 });
    expect(owner.seen).toMatchObject([{ route: 'PUT /v1/tenant/notification-settings', body: settings }]);

    const pro = await world('staff', professional);
    expect(await notifications.saveNotificationSettings(settings)).toMatchObject({ status: 403 });
    expect(pro.seen).toHaveLength(0);
  });
});
