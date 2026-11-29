import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { internalRoutes, type InternalService } from './internal.ts';
import { staffRoutes, type StaffService } from './staff.ts';

// T094 — signupStaff, confirmStaffSignup (públicas) e grantTenantOwner (interna) contra o OpenAPI (REQ-IDN-082/084).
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

const SERVICE = 's'.repeat(40);
const unused = async (): Promise<never> => {
  throw new Error('não usado');
};
const staffService = (): StaffService =>
  new Proxy(
    {
      async signup(i: { email: string; password: string }) {
        if (i.password.length < 12) throw new AppError('identity.password_weak', 422);
        if (i.email.startsWith('limite')) throw new AppError('identity.otp_rate_limited', 429, { vars: { retry_after: 60 } });
      },
      async confirmSignup(token: string) {
        if (token.startsWith('vencido')) throw new AppError('identity.signup_invalid', 400);
        return { mfa_challenge_id: C };
      },
    } as Partial<StaffService>,
    { get: (t, k) => (t as Record<string | symbol, unknown>)[k] ?? unused },
  ) as StaffService;
const internal: InternalService = {
  preRegister: unused,
  inviteOwner: unused,
  bootstrapSre: unused,
  async grantTenantOwner(i) {
    if (i.tenantId === M) throw new AppError('identity.tenant_has_owner', 409);
    return { person_id: C, roles: [...i.roles].sort() };
  },
};

async function build() {
  const app = Fastify({ genReqId: () => newId() });
  await app.register(staffRoutes, { service: staffService(), gatewayToken: () => GW });
  await app.register(internalRoutes, { service: internal, token: () => SERVICE });
  return app;
}

describe('contrato do cadastro de equipe e do Proprietário direto', () => {
  it('signupStaff: 202 sem corpo; senha curta 400/422; limite 429', async () => {
    const app = await build();
    const ok = await app.inject({ method: 'POST', url: '/v1/auth/staff/signup', payload: { email: 'marina@sintetico.test', display_name: 'Marina', password: 'correto-cavalo-bateria' } });
    expect(ok.statusCode).toBe(202);
    expect(ok.headers['cache-control']).toBe('no-store');
    const weak = await app.inject({ method: 'POST', url: '/v1/auth/staff/signup', payload: { email: 'a@sintetico.test', display_name: 'A', password: 'curta' } });
    expect(weak.statusCode).toBe(422);
    expect(conforms('/v1/auth/staff/signup', 'post', 422, weak.json())).toBe(true);
    const many = await app.inject({ method: 'POST', url: '/v1/auth/staff/signup', payload: { email: 'limite@sintetico.test', display_name: 'A', password: 'correto-cavalo-bateria' } });
    expect(many.statusCode).toBe(429);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/staff/signup', payload: { email: 'a@sintetico.test', password: 'x'.repeat(12) } })).statusCode).toBe(400);
  });

  it('confirmStaffSignup: 200 com o desafio; link inválido 400', async () => {
    const app = await build();
    const ok = await app.inject({ method: 'POST', url: '/v1/auth/staff/signup/confirm', payload: { token: 'a'.repeat(43) } });
    expect(conforms('/v1/auth/staff/signup/confirm', 'post', 200, ok.json())).toBe(true);
    const bad = await app.inject({ method: 'POST', url: '/v1/auth/staff/signup/confirm', payload: { token: `vencido${'a'.repeat(30)}` } });
    expect(bad.statusCode).toBe(400);
    expect(conforms('/v1/auth/staff/signup/confirm', 'post', 400, bad.json())).toBe(true);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/staff/signup/confirm', payload: { token: 'curto' } })).statusCode).toBe(400);
  });

  it('grantTenantOwner: só credencial de serviço; 200; 409 com outro Proprietário', async () => {
    const app = await build();
    const payload = { tenant_id: T, account_id: C, roles: ['owner', 'professional'] };
    expect((await app.inject({ method: 'POST', url: '/v1/internal/identity/tenant-owners', payload })).statusCode).toBe(401);
    const ok = await app.inject({ method: 'POST', url: '/v1/internal/identity/tenant-owners', headers: { authorization: `Bearer ${SERVICE}` }, payload });
    expect(conforms('/v1/internal/identity/tenant-owners', 'post', 200, ok.json())).toBe(true);
    const taken = await app.inject({ method: 'POST', url: '/v1/internal/identity/tenant-owners', headers: { authorization: `Bearer ${SERVICE}` }, payload: { ...payload, tenant_id: M } });
    expect(taken.statusCode).toBe(409);
    expect(conforms('/v1/internal/identity/tenant-owners', 'post', 409, taken.json())).toBe(true);
  });
});
