import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import type { IssuedSession } from '../sessions/issue.ts';
import { authRoutes, type AuthService } from './auth.ts';

// T021 — requestOtp, verifyOtp, refreshSession (e getOtpDelivery, smsDeliveryWebhook) contra packages/contracts/openapi/identity.openapi.yaml.
const contracts = fileURLToPath(new URL('../../../../packages/contracts/', import.meta.url));
type Op = { operationId: string; responses: Record<string, { content?: Record<string, { schema: unknown }> }> };
const openapi = parse(readFileSync(`${contracts}openapi/identity.openapi.yaml`, 'utf8')) as { paths: Record<string, Record<string, Op>>; components: { schemas: Record<string, unknown> } };
const ajv = new Ajv2020({ strict: false });
addFormats.default(ajv);
ajv.addSchema(JSON.parse(readFileSync(`${contracts}schemas/problem-details.schema.json`, 'utf8')), 'problem');
const rewrite = (x: unknown) => JSON.parse(JSON.stringify(x).replaceAll('#/components/schemas/', 'idn#/$defs/').replaceAll('../schemas/problem-details.schema.json', 'problem'));
ajv.addSchema({ $id: 'idn', $defs: rewrite(openapi.components.schemas) });
const responseSchema = (path: string, method: string, status: string) => {
  const r = openapi.paths[path]?.[method]?.responses[status];
  const s = r?.content?.['application/json']?.schema;
  return s ? ajv.compile(rewrite(s)) : undefined;
};
const conforms = (path: string, method: string, status: number, body: unknown) => {
  if (status >= 400) {
    const v = ajv.getSchema('problem')!;
    return v(body) ? true : JSON.stringify(v.errors);
  }
  const v = responseSchema(path, method, String(status));
  if (!v) return `sem schema para ${method} ${path} ${status}`;
  return v(body) ? true : JSON.stringify(v.errors);
};

const SESSION = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f';
const CHALLENGE = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0eaa';
const CONSUMER = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0ebb';
const session: IssuedSession = { session_id: SESSION, access_token: 'a.b.c', refresh_token: 'r'.repeat(43), expires_in: 900, kind: 'consumer', refresh_expires_in: 7_776_000, active_tenant_id: null };
const SECRET = 's'.repeat(32);

function fake(): AuthService & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    async requestOtp(i) {
      calls.push(i);
      if (i.phone === '+5511999999999') throw new AppError('identity.otp_rate_limited', 429, { vars: { retry_after: 42 } });
      return { challenge_id: CHALLENGE, resend_after_seconds: 60 };
    },
    async verifyOtp(i) {
      calls.push(i);
      if (i.code !== '123456') throw new AppError('identity.otp_invalid', 400);
      return { ...session, consumer_id: CONSUMER, profile_stage: 1 };
    },
    async delivery(id) {
      return { delivery_failures: id === CHALLENGE ? 3 : 0 };
    },
    async refresh(t) {
      if (t === 'reusado'.padEnd(20, 'x')) throw new AppError('identity.refresh_reused', 401);
      return session;
    },
    async deliveryStatus(ref, status) {
      calls.push({ ref, status });
    },
  };
}

async function build() {
  const service = fake();
  const app = Fastify({ genReqId: () => newId(), trustProxy: true });
  await app.register(authRoutes, { service, webhookSecret: () => SECRET, now: () => new Date('2026-11-28T12:00:00Z') });
  return { app, service };
}

describe('contrato das rotas de OTP e refresh', () => {
  it('requestOtp: 202 no formato do contrato, com o IP do cliente', async () => {
    const { app, service } = await build();
    const r = await app.inject({ method: 'POST', url: '/v1/auth/otp/request', payload: { phone: '+5511988887777', name: 'Ana' }, headers: { 'x-koovela-client-ip': '203.0.113.9' } });
    expect(r.statusCode).toBe(202);
    expect(conforms('/v1/auth/otp/request', 'post', 202, r.json())).toBe(true);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(service.calls[0]).toMatchObject({ phone: '+5511988887777', name: 'Ana', ip: '203.0.113.9' });
  });

  it('requestOtp: limite → 429 em Problem Details com Retry-After; campo extra → 400', async () => {
    const { app } = await build();
    const r = await app.inject({ method: 'POST', url: '/v1/auth/otp/request', payload: { phone: '+5511999999999' } });
    expect(r.statusCode).toBe(429);
    expect(r.headers['retry-after']).toBe('42');
    expect(r.json()).toMatchObject({ code: 'identity.otp_rate_limited' });
    expect(conforms('/v1/auth/otp/request', 'post', 429, r.json())).toBe(true);
    const bad = await app.inject({ method: 'POST', url: '/v1/auth/otp/request', payload: { phone: '+5511988887777', tenant_id: CONSUMER } });
    expect(bad.statusCode).toBe(400);
  });

  it('verifyOtp: 200 AuthResult; código errado → 400 identity.otp_invalid', async () => {
    const { app } = await build();
    const ok = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id: CHALLENGE, code: '123456', surface: 'consumer_app' } });
    expect(ok.statusCode).toBe(200);
    expect(conforms('/v1/auth/otp/verify', 'post', 200, ok.json())).toBe(true);
    expect(ok.json()).toMatchObject({ kind: 'consumer', consumer_id: CONSUMER, profile_stage: 1, access_expires_at: '2026-11-28T12:15:00.000Z' });
    const bad = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id: CHALLENGE, code: '000000', surface: 'consumer_app' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ code: 'identity.otp_invalid' });
    const fmt = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id: CHALLENGE, code: '12a456', surface: 'tenant_web' } });
    expect(fmt.statusCode).toBe(400);
  });

  it('getOtpDelivery: mostra o suporte a partir de 3 falhas', async () => {
    const { app } = await build();
    const r = await app.inject({ method: 'GET', url: `/v1/auth/otp/${CHALLENGE}/delivery` });
    expect(conforms('/v1/auth/otp/{challenge_id}/delivery', 'get', 200, r.json())).toBe(true);
    expect(r.json()).toEqual({ delivery_failures: 3, show_support_contact: true });
    const other = await app.inject({ method: 'GET', url: `/v1/auth/otp/${SESSION}/delivery` });
    expect(other.json()).toEqual({ delivery_failures: 0, show_support_contact: false });
  });

  it('refreshSession: 200 com novo par; reutilização → 401; sem token → 401', async () => {
    const { app } = await build();
    const ok = await app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refresh_token: 'r'.repeat(43) } });
    expect(ok.statusCode).toBe(200);
    expect(conforms('/v1/auth/refresh', 'post', 200, ok.json())).toBe(true);
    const reused = await app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refresh_token: 'reusado'.padEnd(20, 'x') } });
    expect(reused.statusCode).toBe(401);
    expect(reused.json()).toMatchObject({ code: 'identity.refresh_reused' });
    expect(conforms('/v1/auth/refresh', 'post', 401, reused.json())).toBe(true);
    const none = await app.inject({ method: 'POST', url: '/v1/auth/refresh' });
    expect(none.statusCode).toBe(401);
  });

  it('webhook de entrega: segredo obrigatório; status normalizado', async () => {
    const { app, service } = await build();
    const no = await app.inject({ method: 'POST', url: '/v1/webhooks/sms/delivery', payload: { ref: CHALLENGE, status: 'failed' } });
    expect(no.statusCode).toBe(401);
    const ok = await app.inject({ method: 'POST', url: '/v1/webhooks/sms/delivery', payload: { ref: CHALLENGE, status: 'UNDELIVERED', extra: 1 }, headers: { 'x-koovela-webhook-secret': SECRET } });
    expect(ok.statusCode).toBe(204);
    expect(service.calls).toContainEqual({ ref: CHALLENGE, status: 'failed' });
  });
});
