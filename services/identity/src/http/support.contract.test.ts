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
import type { SupportSessionView } from '../support-sessions/sessions.ts';
import { supportRoutes, type SupportService } from './support.ts';

// T069 — openSupportSession, listTenantSupportSessions, getActiveSupportSession e endSupportSessionByTenant.
const contracts = fileURLToPath(new URL('../../../../packages/contracts/', import.meta.url));
type Op = { responses: Record<string, { content?: Record<string, { schema: unknown }> }> };
const openapi = parse(readFileSync(`${contracts}openapi/identity.openapi.yaml`, 'utf8')) as { paths: Record<string, Record<string, Op>>; components: { schemas: Record<string, unknown> } };
const ajv = new Ajv2020({ strict: false });
addFormats.default(ajv);
ajv.addSchema(JSON.parse(readFileSync(`${contracts}schemas/problem-details.schema.json`, 'utf8')), 'problem');
const rewrite = (x: unknown) => JSON.parse(JSON.stringify(x).replaceAll('#/components/schemas/', 'idn#/$defs/'));
ajv.addSchema({ $id: 'idn', $defs: rewrite(openapi.components.schemas) });
const conforms = (path: string, method: string, status: number, body: unknown) => {
  const v = status >= 400 ? ajv.getSchema('problem')! : ajv.compile(rewrite(openapi.paths[path]?.[method]?.responses[String(status)]?.content?.['application/json']?.schema));
  return v(body) ? true : JSON.stringify(v.errors);
};

const T = '0190f0a1-0000-7000-8000-00000000000a';
const SS = '0190f0a1-0000-7000-8000-0000000000f1';
const GW = 'g'.repeat(40);
const view: SupportSessionView = { support_session_id: SS, agent_name: 'Rafael Lima', justification: 'Chamado 1234: agenda não abre', ticket_ref: '1234', started_at: '2026-11-28T12:00:00.000Z', expires_at: '2026-11-28T12:30:00.000Z', ended_at: null, end_reason: null, read_only: false, actions: [{ action: 'appointment.create', result: 'allowed', occurred_at: '2026-11-28T12:05:00.000Z' }] };
const h = (kind: string, tenant?: string) => ({ [GATEWAY_TOKEN_HEADER]: GW, [ACTOR_HEADER]: encodeActor({ kind: kind as 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, ...(tenant ? { tenant_id: tenant } : {}) }) });

const service: SupportService = {
  async open(_a, i) {
    if (i.justification.length < 20) throw new AppError('identity.justification_too_short', 422);
    return { session_id: newId(), access_token: 'a.b.c', refresh_token: 'r'.repeat(43), expires_in: 900, kind: 'support', refresh_expires_in: 1800, active_tenant_id: T, support_session_id: SS, expires_at: '2026-11-28T12:30:00.000Z', read_only: false };
  },
  listOwn: async () => [view],
  endByAgent: async () => undefined,
  listForTenant: async () => [view],
  active: async (t) => (t === T ? view : null),
  async endByTenant(_t, id) {
    if (id !== SS) throw new AppError('platform.not_found', 404);
  },
};

async function build() {
  const app = Fastify({ genReqId: () => newId() });
  await app.register(supportRoutes, { service, gatewayToken: () => GW, now: () => new Date('2026-11-28T12:00:00Z') });
  return app;
}

describe('contrato da sessão de suporte', () => {
  it('openSupportSession: 201 com credencial kind=support; justificativa curta 422', async () => {
    const app = await build();
    const ok = await app.inject({ method: 'POST', url: '/v1/admin/support-sessions', headers: h('platform_admin'), payload: { tenant_id: T, justification: 'Chamado 1234: agenda não abre', duration_minutes: 30 } });
    expect(ok.statusCode).toBe(201);
    expect(conforms('/v1/admin/support-sessions', 'post', 201, ok.json())).toBe(true);
    expect(ok.json()).toMatchObject({ kind: 'support', support_session_id: SS, active_tenant_id: T });
    const short = await app.inject({ method: 'POST', url: '/v1/admin/support-sessions', headers: h('platform_admin'), payload: { tenant_id: T, justification: 'curta' } });
    expect(short.statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: '/v1/admin/support-sessions', headers: h('staff', T), payload: { tenant_id: T, justification: 'x'.repeat(30) } })).statusCode).toBe(401);
  });

  it('listTenantSupportSessions e getActiveSupportSession no formato do contrato', async () => {
    const app = await build();
    expect(conforms('/v1/tenant/support-sessions', 'get', 200, (await app.inject({ url: '/v1/tenant/support-sessions', headers: h('staff', T) })).json())).toBe(true);
    const active = await app.inject({ url: '/v1/tenant/support-sessions/active', headers: h('staff', T) });
    expect(conforms('/v1/tenant/support-sessions/active', 'get', 200, active.json())).toBe(true);
    const none = await app.inject({ url: '/v1/tenant/support-sessions/active', headers: h('staff', newId()) });
    expect(none.json()).toEqual({ session: null });
    expect(conforms('/v1/tenant/support-sessions/active', 'get', 200, none.json())).toBe(true);
  });

  it('endSupportSessionByTenant: 204; de outro tenant 404', async () => {
    const app = await build();
    expect((await app.inject({ method: 'POST', url: `/v1/tenant/support-sessions/${SS}/end`, headers: h('staff', T) })).statusCode).toBe(204);
    const other = await app.inject({ method: 'POST', url: `/v1/tenant/support-sessions/${newId()}/end`, headers: h('staff', T) });
    expect(other.statusCode).toBe(404);
    expect(conforms('/v1/tenant/support-sessions/{id}/end', 'post', 404, other.json())).toBe(true);
  });
});
