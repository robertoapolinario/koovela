import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER } from '@koovela/platform-tenancy';
import type { StaffAuthResult } from '../staff/auth.ts';
import { staffRoutes, type StaffService } from './staff.ts';

// T046 — staffLogin, staffMfa, enroll/confirm TOTP, passkeyOptions/Verify, stepUp, switchTenant, equipe e aceite.
const contracts = fileURLToPath(new URL('../../../../packages/contracts/', import.meta.url));
type Op = { responses: Record<string, { content?: Record<string, { schema: unknown }> }> };
const openapi = parse(readFileSync(`${contracts}openapi/identity.openapi.yaml`, 'utf8')) as { paths: Record<string, Record<string, Op>>; components: { schemas: Record<string, unknown> } };
const ajv = new Ajv2020({ strict: false });
addFormats.default(ajv);
ajv.addSchema(JSON.parse(readFileSync(`${contracts}schemas/problem-details.schema.json`, 'utf8')), 'problem');
const rewrite = (x: unknown) => JSON.parse(JSON.stringify(x).replaceAll('#/components/schemas/', 'idn#/$defs/'));
ajv.addSchema({ $id: 'idn', $defs: rewrite(openapi.components.schemas) });
const conforms = (path: string, method: string, status: number, body: unknown) => {
  if (status >= 400) {
    const v = ajv.getSchema('problem')!;
    return v(body) ? true : JSON.stringify(v.errors);
  }
  const s = openapi.paths[path]?.[method]?.responses[String(status)]?.content?.['application/json']?.schema;
  if (!s) return `sem schema ${method} ${path} ${status}`;
  const v = ajv.compile(rewrite(s));
  return v(body) ? true : JSON.stringify(v.errors);
};

const T = '0190f0a1-0000-7000-8000-00000000000a';
const C = '0190f0a1-0000-7000-8000-0000000000c9';
const M = '0190f0a1-0000-7000-8000-0000000000e1';
const GW = 'g'.repeat(40);
const session: StaffAuthResult = { session_id: '0190f0a1-0000-7000-8000-0000000000d1', access_token: 'a.b.c', refresh_token: 'r'.repeat(43), expires_in: 900, kind: 'staff', refresh_expires_in: 43_200, active_tenant_id: T, access_expires_at: '2026-11-28T12:15:00.000Z', tenants: [{ tenant_id: T, roles: ['owner'] }] };
const staff = (kind = 'staff', tenant: string | null = T) => ({ [GATEWAY_TOKEN_HEADER]: GW, [ACTOR_HEADER]: encodeActor({ kind: kind as 'staff', subject_id: '0190f0a1-0000-7000-8000-0000000000a1', session_id: session.session_id, ...(tenant ? { tenant_id: tenant } : {}), auth_time: 0 }) });

function fake(): StaffService {
  return {
    async login(i) {
      if (i.password !== 'senha certa e longa') throw new AppError('identity.login_failed', 401);
      if (i.email.startsWith('bloq')) throw new AppError('identity.account_locked', 423);
      return { mfa_challenge_id: C, methods: ['totp', 'recovery_code'], enrollment_required: false };
    },
    async mfa(i) {
      if (i.code !== '123456') throw new AppError('identity.mfa_invalid', 400);
      return session;
    },
    startTotp: async () => ({ secret: 'JBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/Koovela:a@b?secret=JBSWY3DPEHPK3PXP' }),
    confirmTotp: async () => ({ ...session, recovery_codes: Array.from({ length: 10 }, (_, i) => `abcdefghj${i}`) }),
    passkeyOptions: async () => ({ mfa_challenge_id: C, options: { challenge: 'x' } }),
    passkeyVerify: async () => session,
    stepUp: async () => session,
    async switchTenant(_a, t) {
      if (t !== T) throw new AppError('platform.not_found', 404);
      return session;
    },
    team: async () => ({ members: [{ membership_id: M, person_id: M, display_name: 'Dona', role: 'owner', branch_ids: [], grants: [] }], invitations: [{ invitation_id: M, email: 'r@sintetico.test', role: 'receptionist', state: 'accepted', expires_at: '2026-12-05T12:00:00.000Z', accepted_by: 'Recepção', accepted_at: '2026-11-29T12:00:00.000Z' }] }),
    invite: async () => ({ invitation_id: M, expires_at: '2026-12-05T12:00:00.000Z' }),
    revokeInvitation: async () => undefined,
    async updateMember() {
      throw new AppError('identity.last_owner', 409);
    },
    removeMember: async () => undefined,
    revokeMemberSessions: async () => undefined,
    accept: async () => ({ tenant_id: T, mfa_challenge_id: C, enrollment_required: true }),
  };
}

async function build() {
  const app = Fastify({ genReqId: () => newId() });
  await app.register(staffRoutes, { service: fake(), gatewayToken: () => GW, now: () => new Date('2026-11-28T12:00:00Z') });
  return app;
}

describe('contrato da equipe', () => {
  it('staffLogin: 200 com desafio; senha errada 401; bloqueada 423', async () => {
    const app = await build();
    const ok = await app.inject({ method: 'POST', url: '/v1/auth/staff/login', payload: { email: 'dona@sintetico.test', password: 'senha certa e longa', surface: 'tenant_web' } });
    expect(conforms('/v1/auth/staff/login', 'post', 200, ok.json())).toBe(true);
    const bad = await app.inject({ method: 'POST', url: '/v1/auth/staff/login', payload: { email: 'dona@sintetico.test', password: 'errada', surface: 'tenant_web' } });
    expect(bad.statusCode).toBe(401);
    expect(conforms('/v1/auth/staff/login', 'post', 401, bad.json())).toBe(true);
    const locked = await app.inject({ method: 'POST', url: '/v1/auth/staff/login', payload: { email: 'bloq@sintetico.test', password: 'senha certa e longa', surface: 'tenant_web' } });
    expect(locked.statusCode).toBe(423);
  });

  it('staffMfa, cadastro do TOTP e passkey no formato do contrato', async () => {
    const app = await build();
    const m = await app.inject({ method: 'POST', url: '/v1/auth/staff/mfa', payload: { mfa_challenge_id: C, method: 'totp', code: '123456' } });
    expect(conforms('/v1/auth/staff/mfa', 'post', 200, m.json())).toBe(true);
    expect(m.json()).toMatchObject({ kind: 'staff', tenants: [{ tenant_id: T, roles: ['owner'] }] });
    expect((await app.inject({ method: 'POST', url: '/v1/auth/staff/mfa', payload: { mfa_challenge_id: C, method: 'totp', code: '000000' } })).statusCode).toBe(400);
    const e = await app.inject({ method: 'POST', url: '/v1/auth/staff/mfa/totp/enroll', payload: { mfa_challenge_id: C } });
    expect(conforms('/v1/auth/staff/mfa/totp/enroll', 'post', 200, e.json())).toBe(true);
    const c = await app.inject({ method: 'POST', url: '/v1/auth/staff/mfa/totp/confirm', payload: { mfa_challenge_id: C, code: '123456' } });
    expect(conforms('/v1/auth/staff/mfa/totp/confirm', 'post', 200, c.json())).toBe(true);
    expect(c.json().recovery_codes).toHaveLength(10);
    const po = await app.inject({ method: 'POST', url: '/v1/auth/passkey/options', payload: { purpose: 'authenticate', surface: 'tenant_web' } });
    expect(conforms('/v1/auth/passkey/options', 'post', 200, po.json())).toBe(true);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/passkey/options', payload: { purpose: 'register', surface: 'tenant_web' } })).statusCode).toBe(400);
    const pv = await app.inject({ method: 'POST', url: '/v1/auth/passkey/verify', payload: { mfa_challenge_id: C, authentication: { id: 'x' } } });
    expect(conforms('/v1/auth/passkey/verify', 'post', 200, pv.json())).toBe(true);
  });

  it('stepUp e switchTenant pedem o ator do gateway; outro tenant → 404', async () => {
    const app = await build();
    expect((await app.inject({ method: 'POST', url: '/v1/auth/step-up', payload: { method: 'totp', code: '123456' } })).statusCode).toBe(401);
    const su = await app.inject({ method: 'POST', url: '/v1/auth/step-up', headers: staff(), payload: { method: 'totp', code: '123456' } });
    expect(conforms('/v1/auth/step-up', 'post', 200, su.json())).toBe(true);
    const sw = await app.inject({ method: 'POST', url: '/v1/auth/switch-tenant', headers: staff(), payload: { tenant_id: T } });
    expect(conforms('/v1/auth/switch-tenant', 'post', 200, sw.json())).toBe(true);
    const other = await app.inject({ method: 'POST', url: '/v1/auth/switch-tenant', headers: staff(), payload: { tenant_id: M } });
    expect(other.statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/switch-tenant', headers: staff('consumer'), payload: { tenant_id: T } })).statusCode).toBe(401);
  });

  it('equipe: lista, convite 201, revogar 204, último Proprietário 409, remover 204, encerrar sessões 204', async () => {
    const app = await build();
    const list = await app.inject({ url: '/v1/tenant/team', headers: staff() });
    expect(conforms('/v1/tenant/team', 'get', 200, list.json())).toBe(true);
    const inv = await app.inject({ method: 'POST', url: '/v1/tenant/team/invitations', headers: staff(), payload: { email: 'r@sintetico.test', role: 'receptionist', branch_ids: [M] } });
    expect(inv.statusCode).toBe(201);
    expect(conforms('/v1/tenant/team/invitations', 'post', 201, inv.json())).toBe(true);
    expect((await app.inject({ method: 'DELETE', url: `/v1/tenant/team/invitations/${M}`, headers: staff() })).statusCode).toBe(204);
    const last = await app.inject({ method: 'PATCH', url: `/v1/tenant/team/members/${M}`, headers: staff(), payload: { role: 'manager' } });
    expect(last.statusCode).toBe(409);
    expect(conforms('/v1/tenant/team/members/{membership_id}', 'patch', 409, last.json())).toBe(true);
    expect((await app.inject({ method: 'DELETE', url: `/v1/tenant/team/members/${M}`, headers: staff() })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/v1/tenant/team/members/${M}/sessions`, headers: staff() })).statusCode).toBe(204);
    // Sem tenant ativo na credencial: nada do painel.
    expect((await app.inject({ url: '/v1/tenant/team', headers: staff('staff', null) })).statusCode).toBe(404);
  });

  it('acceptInvitation: 200; token malformado → 410', async () => {
    const app = await build();
    const ok = await app.inject({ method: 'POST', url: `/v1/invitations/${'t'.repeat(43)}/accept`, payload: { display_name: 'Recepção', password: 'uma senha boa e longa' } });
    expect(conforms('/v1/invitations/{token}/accept', 'post', 200, ok.json())).toBe(true);
    expect((await app.inject({ method: 'POST', url: '/v1/invitations/curto/accept' })).statusCode).toBe(410);
  });
});
