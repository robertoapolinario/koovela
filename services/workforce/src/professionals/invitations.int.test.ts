import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { GW_TOKEN, ownerHeaders, startWorkforceEnv, SVC_TOKEN, type WorkforceEnv } from '../__tests__/workforce-env.ts';
import { domainModule } from '../index.ts';
import { workforcePlugin } from '../plugin.ts';
import { sharedSpaces } from '../tenant-db.ts';

// Do convite ao aplicativo: os consumidores e a tarefa registrados no domínio, com o `core` respondendo pelo contrato da 003.
const IDENTITY_TOKEN = 'i'.repeat(40);
type Accepted = { person_id: string; invitations: { invitation_id: string; invited_by: string; created_at: string }[] };
const accepted = new Map<string, Accepted[]>();
let calls = 0;
let broken = false;

let env: WorkforceEnv;
let core: FastifyInstance;
let app: FastifyInstance;
let lastInvitation = '';

beforeAll(async () => {
  env = await startWorkforceEnv();
  core = Fastify();
  core.post('/v1/internal/identity/staff/accepted-invitations', async (req, reply) => {
    calls++;
    if (broken) return reply.status(503).send();
    if (req.headers.authorization !== `Bearer ${IDENTITY_TOKEN}`) return reply.status(401).send();
    return { items: accepted.get((req.body as { tenant_id: string }).tenant_id) ?? [] };
  });
  const coreUrl = await core.listen({ port: 0, host: '127.0.0.1' });
  Object.assign(process.env, { MYSQL_HOST: env.admin.host, MYSQL_PORT: String(env.admin.port), CORE_URL: coreUrl, IDENTITY_SERVICE_TOKEN: IDENTITY_TOKEN });
  app = Fastify({ genReqId: () => newId() });
  await app.register(workforcePlugin, {
    db: env.spaces.platform,
    spaces: env.spaces,
    ports: {
      ...env.ports,
      identity: {
        ...env.ports.identity,
        async inviteStaff() {
          lastInvitation = newId();
          return { invitation_id: lastInvitation, expires_at: new Date().toISOString() };
        },
      },
    },
    store: env.store,
    cdnBaseUrl: 'https://cdn.koovela.com',
    maxBytes: 5_000_000,
    gatewayToken: GW_TOKEN,
    serviceToken: SVC_TOKEN,
    releaseOn: () => true,
  });
});
beforeEach(() => {
  accepted.clear();
  calls = 0;
  broken = false;
});
afterAll(async () => {
  await app?.close();
  await core?.close();
  await sharedSpaces().destroy();
  await env?.stop();
});

const joined = (tenantId: string, personId: string, role = 'professional') => {
  const consumer = domainModule.consumers?.find((c) => c.topology.exchange === 'identity.events' && c.topology.bindings.includes('identity.staff.joined.v1'));
  return consumer!.handle(
    env.spaces.platform,
    createEnvelope({ event_type: 'identity.staff.joined.v1', tenant_id: tenantId, actor: { type: 'system', id: 'identity' }, correlation_id: newId(), data: { invitation_id: newId(), person_id: personId, role } }),
  );
};
const runJob = () => domainModule.jobs!.find((j) => j.name === 'link-accepted-invites')!.run(env.spaces.platform);

async function salon() {
  const tenantId = await env.provision();
  const { businessId, branchIds } = await env.seedBusiness(tenantId, { branches: [{ name: 'Matriz' }] });
  const owner = newId();
  const invite = async (name: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/tenant/professionals',
      headers: ownerHeaders(tenantId, { accountId: owner }),
      payload: { business_id: businessId, branch_ids: branchIds, display_name: name, email: 'colab@sintetico.test', engagement_kind: 'commissioned', start_date: '2026-07-01' },
    });
    expect(res.statusCode).toBe(201);
    return { id: (res.json() as { professional_id: string }).professional_id, invitationId: lastInvitation };
  };
  /** Cadastro como os feitos antes desta correção: sem o convite gravado. */
  const forget = (id: string) => env.spaces.tenant(tenantId).updateTable('workforce_professional').set({ invitation_id: null }).where('professional_id', '=', uuidToBin(id)).execute();
  const profile = (personId: string) => app.inject({ url: '/v1/pro/profile', headers: ownerHeaders(tenantId, { roles: ['professional'], accountId: personId }) });
  return { tenantId, owner, invite, forget, profile };
}
const person = (invitations: Accepted['invitations'], personId = newId()): Accepted => ({ person_id: personId, invitations });

describe('colaborador convidado chega ao próprio cadastro (spec 007)', () => {
  it('ao aceitar, o perfil dele abre; antes, não', async () => {
    const s = await salon();
    const ana = await s.invite('Ana');
    await s.invite('Bia');
    // O convite foi reenviado: o aceito é outro, mas o do cadastro está na lista.
    const p = person([{ invitation_id: ana.invitationId, invited_by: s.owner, created_at: new Date().toISOString() }, { invitation_id: newId(), invited_by: newId(), created_at: new Date().toISOString() }]);
    expect((await s.profile(p.person_id)).statusCode).toBe(404);

    accepted.set(s.tenantId, [p]);
    expect(await joined(s.tenantId, p.person_id)).toBe('linked');
    const res = await s.profile(p.person_id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ professional_id: ana.id, display_name: 'Ana' });
    expect(await joined(s.tenantId, p.person_id)).toBe('nothing_to_link');
  });

  it('a tarefa alcança quem aceitou antes da correção, por quem convidou e pela hora', async () => {
    const s = await salon();
    const ana = await s.invite('Ana');
    await s.forget(ana.id);
    const now = new Date(Date.now() + 1000).toISOString();
    const other = person([{ invitation_id: newId(), invited_by: newId(), created_at: now }]);
    const old = person([{ invitation_id: newId(), invited_by: s.owner, created_at: new Date(Date.now() - 3_600_000).toISOString() }]);
    const p = person([{ invitation_id: ana.invitationId, invited_by: s.owner, created_at: now }]);
    accepted.set(s.tenantId, [other, old, p]);
    expect(await runJob()).toBe(1);
    expect((await s.profile(p.person_id)).json()).toMatchObject({ professional_id: ana.id });
    expect((await s.profile(other.person_id)).statusCode).toBe(404);
  });

  it('na dúvida entre dois cadastros antigos, não liga ninguém', async () => {
    const s = await salon();
    for (const name of ['Ana', 'Bia']) await s.forget((await s.invite(name)).id);
    const p = person([{ invitation_id: newId(), invited_by: s.owner, created_at: new Date(Date.now() + 1000).toISOString() }]);
    accepted.set(s.tenantId, [p]);
    expect(await runJob()).toBe(0);
    expect((await s.profile(p.person_id)).statusCode).toBe(404);
  });

  it('convite de outro papel não consulta a identidade; falha da identidade não é engolida', async () => {
    const s = await salon();
    await s.invite('Ana');
    expect(await joined(s.tenantId, newId(), 'manager')).toBe('ignored');
    expect(calls).toBe(0);
    broken = true;
    await expect(joined(s.tenantId, newId())).rejects.toThrow('503');
  });
});

it('autônomo: o cadastro criado no onboarding já é da pessoa dona, com os campos que a 005 publica', async () => {
  const tenantId = await env.provision();
  const [ownerPerson, businessId, branchId] = [newId(), newId(), newId()];
  const consumer = domainModule.consumers!.find((c) => c.topology.bindings.includes('tenancy.client.onboarded.v1'))!;
  await consumer.handle(
    env.spaces.platform,
    createEnvelope({
      event_type: 'tenancy.client.onboarded.v1',
      tenant_id: tenantId,
      actor: { type: 'system', id: 'tenancy' },
      correlation_id: newId(),
      data: { path: 'solo', owner_person_id: ownerPerson, owner_account_id: newId(), business_id: businessId, branch_id: branchId, vertical_code: 'nails', acquisition_channel: null, acquisition_ref: null, notify_owner_by_email: false },
    }),
  );
  const res = await app.inject({ url: '/v1/pro/profile', headers: ownerHeaders(tenantId, { roles: ['professional'], accountId: ownerPerson }) });
  expect(res.statusCode).toBe(200);
});
