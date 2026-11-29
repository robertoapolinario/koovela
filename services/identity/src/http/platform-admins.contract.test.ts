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
import type { AdminView } from '../platform-admins/admins.ts';
import { platformAdminRoutes, type AdminsService } from './platform-admins.ts';

// T063 — createPlatformAdmin, deactivatePlatformAdmin (e list, me, activate) contra o OpenAPI.
const contracts = fileURLToPath(new URL('../../../../packages/contracts/', import.meta.url));
type Op = { responses: Record<string, { content?: Record<string, { schema: unknown }> }> };
const openapi = parse(readFileSync(`${contracts}openapi/identity.openapi.yaml`, 'utf8')) as { paths: Record<string, Record<string, Op>> };
const ajv = new Ajv2020({ strict: false });
addFormats.default(ajv);
ajv.addSchema(JSON.parse(readFileSync(`${contracts}schemas/problem-details.schema.json`, 'utf8')), 'problem');
const conforms = (path: string, method: string, status: number, body: unknown) => {
  const v = status >= 400 ? ajv.getSchema('problem')! : ajv.compile(openapi.paths[path]?.[method]?.responses[String(status)]?.content?.['application/json']?.schema as object);
  return v(body) ? true : JSON.stringify(v.errors);
};

const SRE = '0190f0a1-0000-7000-8000-0000000000a1';
const GW = 'g'.repeat(40);
const view: AdminView = { account_id: SRE, display_name: 'SRE Um', email: 'sre@sintetico.test', profile: 'sre', support_level: null, state: 'active', mfa_enrolled: true };
const headers = (kind = 'platform_admin') => ({ [GATEWAY_TOKEN_HEADER]: GW, [ACTOR_HEADER]: encodeActor({ kind: kind as 'platform_admin', subject_id: SRE, session_id: newId(), auth_time: 0 }) });

const service: AdminsService = {
  list: async () => [view],
  async create(_a, i) {
    if (i.email.startsWith('dup')) throw new AppError('identity.account_exists', 409);
    return { account_id: newId() };
  },
  async deactivate(_a, id) {
    if (id === SRE) throw new AppError('identity.last_sre', 409);
  },
  me: async () => view,
  async activate(token) {
    if (token.startsWith('x')) throw new AppError('identity.email_link_invalid', 400);
    return { mfa_challenge_id: newId() };
  },
  async resetMfa(_a, id) {
    if (id === SRE) throw new AppError('authz.forbidden', 403);
  },
};

async function build() {
  const app = Fastify({ genReqId: () => newId() });
  await app.register(platformAdminRoutes, { service, gatewayToken: () => GW });
  return app;
}

describe('contrato das contas da Gestão', () => {
  it('createPlatformAdmin: 201; e-mail repetido 409; sem ator da Gestão 401', async () => {
    const app = await build();
    const ok = await app.inject({ method: 'POST', url: '/v1/admin/platform-admins', headers: headers(), payload: { email: 'sup@sintetico.test', profile: 'support', support_level: 'n2' } });
    expect(ok.statusCode).toBe(201);
    expect(conforms('/v1/admin/platform-admins', 'post', 201, ok.json())).toBe(true);
    const dup = await app.inject({ method: 'POST', url: '/v1/admin/platform-admins', headers: headers(), payload: { email: 'dup@sintetico.test', profile: 'growth' } });
    expect(dup.statusCode).toBe(409);
    expect(conforms('/v1/admin/platform-admins', 'post', 409, dup.json())).toBe(true);
    expect((await app.inject({ method: 'POST', url: '/v1/admin/platform-admins', headers: headers('staff'), payload: { email: 'a@b.c', profile: 'sre' } })).statusCode).toBe(401);
  });

  it('deactivatePlatformAdmin: 204; último SRE 409', async () => {
    const app = await build();
    expect((await app.inject({ method: 'POST', url: `/v1/admin/platform-admins/${newId()}/deactivate`, headers: headers() })).statusCode).toBe(204);
    const last = await app.inject({ method: 'POST', url: `/v1/admin/platform-admins/${SRE}/deactivate`, headers: headers() });
    expect(last.statusCode).toBe(409);
    expect(conforms('/v1/admin/platform-admins/{account_id}/deactivate', 'post', 409, last.json())).toBe(true);
  });

  it('list, me e activate no formato do contrato', async () => {
    const app = await build();
    expect(conforms('/v1/admin/platform-admins', 'get', 200, (await app.inject({ url: '/v1/admin/platform-admins', headers: headers() })).json())).toBe(true);
    expect(conforms('/v1/admin/me', 'get', 200, (await app.inject({ url: '/v1/admin/me', headers: headers() })).json())).toBe(true);
    const act = await app.inject({ method: 'POST', url: '/v1/auth/staff/activate', payload: { token: 't'.repeat(43), password: 'uma senha boa e longa' } });
    expect(conforms('/v1/auth/staff/activate', 'post', 200, act.json())).toBe(true);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/staff/activate', payload: { token: 'x'.repeat(43), password: 'uma senha boa e longa' } })).statusCode).toBe(400);
  });

  it('resetStaffMfa: 204 com justificativa; sem ela 400; a própria conta 403', async () => {
    const app = await build();
    const url = (id: string) => `/v1/admin/staff/${id}/mfa-reset`;
    const just = { justification: 'Chamado 1234: identidade confirmada por vídeo' };
    expect((await app.inject({ method: 'POST', url: url(newId()), headers: headers(), payload: just })).statusCode).toBe(204);
    const bad = await app.inject({ method: 'POST', url: url(newId()), headers: headers(), payload: { justification: 'curta' } });
    expect(bad.statusCode).toBe(400);
    expect(conforms('/v1/admin/staff/{account_id}/mfa-reset', 'post', 400, bad.json())).toBe(true);
    expect((await app.inject({ method: 'POST', url: url(SRE), headers: headers(), payload: just })).statusCode).toBe(403);
  });
});
