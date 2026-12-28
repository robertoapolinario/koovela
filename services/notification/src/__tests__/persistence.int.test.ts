import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { authorizer, buildGateway } from '@koovela/gateway';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { credentialIssuer } from '@koovela/testing-isolation';
import type { NotificationPorts } from '../clients/ports.ts';
import { DbPreferencesStore } from '../preferences/db-preferences.ts';
import { signUnsubscribeLink } from '../preferences/unsubscribe.ts';
import { DeviceStore } from '../devices/devices.ts';
import { InboxStore } from '../inbox/inbox.ts';
import { DbManageLinkStore } from '../manage-link/db-manage-link.ts';
import { hashManageToken } from '../manage-link/manage-link.ts';
import { notificationPlugin } from '../plugin.ts';
import { actorHeaders, GW_TOKEN, startNotificationEnv, type NotificationEnv } from './notification-env.ts';

/**
 * Persistência das preferências, links, aparelhos e central (T021, T028, T030, T040; REQ-NOT-020/023/040/041/070)
 * com MySQL real. Cada `boot()` é um processo novo: o que não estiver no banco se perde entre um e outro.
 */
const SECRET = 'u'.repeat(64);
const HOUR = 3_600_000;
const PREFS = '/v1/consumer/notification-preferences';
const subscription = { endpoint: 'https://push.example.test/abc', keys: { p256dh: 'chave-publica', auth: 'auth' } };

let env: NotificationEnv;
const apps: FastifyInstance[] = [];

async function boot(ports?: NotificationPorts): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(notificationPlugin, { spaces: env.openSpaces(), gatewayToken: GW_TOKEN, unsubscribeSecret: SECRET, webhookSecret: 'w'.repeat(20), ...(ports ? { ports } : {}) });
  apps.push(app);
  return app;
}

beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => {
  for (const a of apps) await a.close();
  await env?.stop();
});

describe('preferências do consumidor', () => {
  it('valem depois de reiniciar, só para quem escolheu, sempre com a central', async () => {
    const [ana, bia] = [newId(), newId()];
    const saved = await (await boot()).inject({ method: 'PUT', url: PREFS, headers: actorHeaders('consumer', ana), payload: { groups: { essential: ['email'], reminders: ['sms', 'browser'] } } });
    expect(saved.statusCode).toBe(200);

    const app = await boot();
    const read = async (id: string) => (await app.inject({ url: PREFS, headers: actorHeaders('consumer', id) })).json<{ groups: unknown }>().groups;
    expect(await read(ana)).toEqual({ essential: ['email', 'inbox'], reminders: ['sms', 'browser', 'inbox'], post_service: ['push', 'sms', 'email', 'inbox'] });
    expect(await read(bia)).toEqual({ essential: ['push', 'sms', 'email', 'inbox'], reminders: ['push', 'sms', 'email', 'inbox'], post_service: ['push', 'sms', 'email', 'inbox'] });
  });

  it('essenciais sem canal: 422 e nenhum grupo do pedido é gravado', async () => {
    const id = newId();
    const app = await boot();
    const r = await app.inject({ method: 'PUT', url: PREFS, headers: actorHeaders('consumer', id), payload: { groups: { reminders: ['sms'], essential: [] } } });
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ code: 'notification.essential_without_channel' });
    const after = await app.inject({ url: PREFS, headers: actorHeaders('consumer', id) });
    expect(after.json()).toMatchObject({ groups: { reminders: ['push', 'sms', 'email', 'inbox'] } });
  });

  it('exige o ator do gateway: cabeçalho do cliente não vale e a equipe não entra', async () => {
    const app = await boot();
    for (const url of [PREFS, '/v1/consumer/inbox']) {
      expect((await app.inject({ url, headers: { 'x-consumer-id': newId() } })).statusCode).toBe(401);
      expect((await app.inject({ url, headers: { ...actorHeaders('consumer', newId()), 'x-koovela-gateway-token': 'x'.repeat(40) } })).statusCode).toBe(401);
      expect((await app.inject({ url, headers: actorHeaders('staff', newId()) })).statusCode).toBe(403);
    }
  });

  it('recusa corpo fora do contrato', async () => {
    const r = await (await boot()).inject({ method: 'PUT', url: PREFS, headers: actorHeaders('consumer', newId()), payload: { groups: { reminders: ['fax'] } } });
    expect(r.statusCode).toBe(400);
  });

  it('descadastro em um clique tira o e-mail do grupo e repetir não duplica o registro', async () => {
    const id = newId();
    const url = `/v1/unsubscribe/${signUnsubscribeLink({ consumerId: id, group: 'reminders', channel: 'email' }, SECRET)}`;
    for (let i = 0; i < 2; i++) {
      const r = await (await boot()).inject({ method: 'POST', url });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ unsubscribed: true, group: 'reminders', channel: 'email' });
    }
    const spaces = env.openSpaces();
    expect(await new DbPreferencesStore(spaces.global).get(id, 'reminders')).toEqual(['push', 'sms', 'inbox']);
    expect(await spaces.global.selectFrom('notification_unsubscribe').select('group').where('consumer_id', '=', uuidToBin(id)).execute()).toHaveLength(1);
  });

  it('descadastro com assinatura de outro segredo: 404 e nada muda', async () => {
    const id = newId();
    const r = await (await boot()).inject({ method: 'POST', url: `/v1/unsubscribe/${signUnsubscribeLink({ consumerId: id, group: 'reminders', channel: 'email' }, 'outro')}` });
    expect(r.statusCode).toBe(404);
    expect(await new DbPreferencesStore(env.openSpaces().global).get(id, 'reminders')).toContain('email');
  });

  it('promoções começam desligadas: só com opt-in (REQ-NOT-042)', async () => {
    expect(await new DbPreferencesStore(env.openSpaces().global).get(newId(), 'promotional')).toEqual(['inbox']);
  });
});

describe('aparelhos', () => {
  const post = async (consumer: string, payload: Record<string, unknown>) =>
    (await boot()).inject({ method: 'POST', url: '/v1/consumer/devices', headers: actorHeaders('consumer', consumer), payload });

  it('guarda push e navegador, sem repetir o mesmo aparelho', async () => {
    const id = newId();
    const push = `ExponentPushToken[${newId()}]`;
    for (const token of [push, push]) expect((await post(id, { channel: 'push', token })).statusCode).toBe(201);
    expect((await post(id, { channel: 'browser', token: JSON.stringify({ ...subscription, expirationTime: null }) })).statusCode).toBe(201);
    const devices = await new DeviceStore(env.openSpaces().global).listActive(id);
    expect(devices).toHaveLength(2);
    expect(devices).toEqual(expect.arrayContaining([{ channel: 'push', address: push, keys: {} }, { channel: 'browser', address: subscription.endpoint, keys: subscription.keys }]));
  });

  it('o aparelho passa a ser de quem entrou por último', async () => {
    const [antes, depois] = [newId(), newId()];
    const token = `ExponentPushToken[${newId()}]`;
    await post(antes, { channel: 'push', token });
    await post(depois, { channel: 'push', token });
    const store = new DeviceStore(env.openSpaces().global);
    expect(await store.listActive(antes)).toEqual([]);
    expect(await store.listActive(depois)).toHaveLength(1);
  });

  it('token suspenso sai do envio, aparece no perfil e volta quando o aparelho se registra', async () => {
    const id = newId();
    const token = `ExponentPushToken[${newId()}]`;
    await post(id, { channel: 'push', token });
    const store = new DeviceStore(env.openSpaces().global);
    await store.suspend('push', token, 'invalid_token');
    expect(await store.listActive(id)).toEqual([]);
    const profile = await (await boot()).inject({ url: PREFS, headers: actorHeaders('consumer', id) });
    expect(profile.json()).toMatchObject({ destinations: [{ channel: 'push', state: 'suspended', suspend_reason: 'invalid_token' }] });
    expect(profile.body).not.toContain(token);
    await post(id, { channel: 'push', token });
    expect(await store.listActive(id)).toHaveLength(1);
  });

  it('inscrição do navegador sem chaves ou sem https é recusada', async () => {
    for (const token of ['{"endpoint":"webpush-pending"}', 'não é json', JSON.stringify({ ...subscription, endpoint: 'http://push.example.test/a' })]) {
      expect((await post(newId(), { channel: 'browser', token })).statusCode).toBe(400);
    }
  });
});

describe('central de avisos', () => {
  it('lista os avisos do consumidor, do mais novo ao mais antigo, em páginas', async () => {
    const [ana, bia, tenant] = [newId(), newId(), newId()];
    const store = new InboxStore(env.openSpaces().global);
    for (const n of [1, 2, 3]) await store.add({ consumerId: ana, tenantId: tenant, typeCode: 'appointment_confirmed', title: `Aviso ${n}`, body: 'corpo' });
    await store.add({ consumerId: bia, tenantId: tenant, typeCode: 'appointment_confirmed', title: 'De outra pessoa', body: 'corpo' });

    const res = await (await boot()).inject({ url: '/v1/consumer/inbox', headers: actorHeaders('consumer', ana) });
    expect(res.statusCode).toBe(200);
    const { items } = res.json<{ items: { title: string; inbox_item_id: string }[] }>();
    expect(items.map((i) => i.title)).toEqual(['Aviso 3', 'Aviso 2', 'Aviso 1']);
    expect(items[0]).toMatchObject({ tenant_id: tenant, type_code: 'appointment_confirmed', read_at: null });

    const first = await store.list(ana, { limit: 2 });
    expect(first.items.map((i) => i.title)).toEqual(['Aviso 3', 'Aviso 2']);
    const second = await store.list(ana, { limit: 2, cursor: first.next_cursor ?? undefined });
    expect(second.items.map((i) => i.title)).toEqual(['Aviso 1']);
    expect(second.next_cursor).toBeNull();
  });
});

describe('link de gestão', () => {
  const issue = async (at = new Date(Date.now() + 48 * HOUR)) => {
    const tenantId = await env.provision();
    const input = { tenantId, appointmentId: newId(), consumerId: newId(), appointmentAt: at };
    const store = new DbManageLinkStore(env.openSpaces());
    return { store, ...input, ...(await store.issue(input)) };
  };

  it('continua válido depois de reiniciar e guarda só o hash do token', async () => {
    const l = await issue();
    const r = await (await boot()).inject({ url: `/v1/a/${l.token}` });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ appointment_id: l.appointmentId, expires_at: new Date(l.appointmentAt.getTime() + 24 * HOUR).toISOString(), attendance_confirmed: false });
    const row = await env.openSpaces().tenant(l.tenantId).selectFrom('notification_manage_link').selectAll().executeTakeFirstOrThrow();
    expect(row.token_hash).toBe(hashManageToken(l.token));
    expect(row.uses).toBe(1);
    expect(JSON.stringify(row)).not.toContain(l.token);
  });

  it('confirma a presença sem OTP e repetir mantém o primeiro horário', async () => {
    const l = await issue();
    const confirm = async () => (await boot()).inject({ method: 'POST', url: `/v1/a/${l.token}/confirm-attendance`, payload: { channel: 'web_link' } });
    const first = await confirm();
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ appointment_id: l.appointmentId, attendance_confirmed: true });
    expect((await confirm()).json()).toEqual(first.json());
    expect((await (await boot()).inject({ url: `/v1/a/${l.token}` })).json()).toMatchObject({ attendance_confirmed: true });
  });

  it('vencido, revogado, adulterado ou de tenant que não existe: sempre o mesmo 404', async () => {
    const app = await boot();
    const status = async (token: string) => {
      const r = await app.inject({ url: `/v1/a/${token}` });
      expect(r.body).not.toContain(token);
      return [r.statusCode, r.json<{ code: string }>().code];
    };
    const notFound = [404, 'notification.manage_link_not_found'];
    const expired = await issue(new Date(Date.now() - 25 * HOUR));
    const revoked = await issue();
    expect(await revoked.store.revokeForAppointment(revoked.tenantId, revoked.appointmentId)).toBe(1);
    const [good, other] = [await issue(), await issue()];
    // Segredo de um link com o tenant de outro: o hash não confere em nenhum dos dois.
    const mixed = Buffer.concat([Buffer.from(other.token, 'base64url').subarray(0, 16), Buffer.from(good.token, 'base64url').subarray(16)]).toString('base64url');
    const ghost = Buffer.concat([uuidToBin(newId()), Buffer.alloc(16, 7)]).toString('base64url');
    for (const token of [expired.token, revoked.token, mixed, ghost, 'curto']) expect(await status(token)).toEqual(notFound);
    expect((await app.inject({ url: `/v1/a/${good.token}` })).statusCode).toBe(200);
  });

  it('não aceita "OTP conferido" dito pelo cliente', async () => {
    const l = await issue();
    const cancelSpy = vi.fn(async () => ({ appointment_id: l.appointmentId, state: 'CANCELADO_USUARIO' }));
    const rescheduleSpy = vi.fn(async () => ({ appointment_id: newId(), state: 'CONFIRMADO', starts_at: new Date().toISOString() }));
    const app = await boot({
      contact: async () => null,
      businesses: async () => [],
      itemName: async () => null,
      appointmentState: async () => 'CONFIRMADO',
      cancelAppointment: cancelSpy,
      rescheduleAppointment: rescheduleSpy,
    });
    expect((await app.inject({ method: 'POST', url: `/v1/a/${l.token}/manage`, payload: { action: 'cancel', otpVerified: true } })).statusCode).toBe(404);
    for (const path of ['cancel', 'reschedule']) {
      const res = await app.inject({ method: 'POST', url: `/v1/a/${l.token}/${path}`, payload: { action: 'cancel', otpVerified: true } });
      expect(res.statusCode).toBe(400);
      expect(res.json<{ code: string }>().code).toBe('platform.validation_failed');
    }
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(rescheduleSpy).not.toHaveBeenCalled();
  });
});

describe('um só endereço entre gateway e serviço', () => {
  it('preferências, central, aparelhos, link e descadastro respondem pela borda; os endereços antigos não existem', async () => {
    const consumer = newId();
    const core = await boot();
    const issuer = credentialIssuer();
    const f = (async (url: URL | string, init: RequestInit = {}) => {
      const u = new URL(String(url));
      const r = await core.inject({ method: (init.method ?? 'GET') as 'GET', url: u.pathname + u.search, headers: init.headers as Record<string, string>, ...(init.body ? { payload: String(init.body) } : {}) });
      return new Response(r.body, { status: r.statusCode, headers: { 'content-type': String(r.headers['content-type'] ?? 'application/json') } });
    }) as typeof fetch;
    const gateway = await buildGateway({
      version: 't',
      corsAllowedOrigins: [],
      probes: [],
      rateLimit: { max: 1000, windowSeconds: 60 },
      authn: { jwks: () => issuer.jwks(), revoked: { exists: async () => 0 } },
      core: {
        coreUrl: 'http://core',
        fetch: f,
        gatewayToken: GW_TOKEN,
        authorize: authorizer({ context: async (a) => ({ subject_id: a.subject_id, roles: [{ role: 'consumer' }] }) as never, record: async () => undefined }),
      },
    });
    apps.push(gateway);
    const { token } = await issuer.issue({ kind: 'consumer', subject_id: consumer });
    const auth = { authorization: `Bearer ${token}` };
    const tenantId = await env.provision();
    const link = await new DbManageLinkStore(env.openSpaces()).issue({ tenantId, appointmentId: newId(), consumerId: consumer, appointmentAt: new Date(Date.now() + HOUR) });

    const call = async (method: 'GET' | 'PUT' | 'POST', url: string, payload?: Record<string, unknown>, headers: Record<string, string> = auth) =>
      (await gateway.inject({ method, url, headers, ...(payload ? { payload } : {}) })).statusCode;
    expect(await call('PUT', PREFS, { groups: { essential: ['sms'] } })).toBe(200);
    expect(await call('GET', PREFS)).toBe(200);
    expect(await call('GET', PREFS, undefined, {})).toBe(401);
    expect(await call('GET', '/v1/consumer/inbox')).toBe(200);
    expect(await call('POST', '/v1/consumer/devices', { channel: 'push', token: 'ExponentPushToken[borda]' })).toBe(201);
    expect(await call('GET', `/v1/a/${link.token}`, undefined, {})).toBe(200);
    expect(await call('POST', `/v1/a/${link.token}/confirm-attendance`, { channel: 'web_link' }, {})).toBe(200);
    expect(await call('POST', `/v1/unsubscribe/${signUnsubscribeLink({ consumerId: consumer, group: 'reminders', channel: 'email' }, SECRET)}`, undefined, {})).toBe(200);

    for (const app of [gateway, core]) {
      expect((await app.inject({ url: '/v1/consumer/preferences', headers: { ...auth, ...actorHeaders('consumer', consumer) } })).statusCode).toBe(404);
    }
  });
});
