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
import { meRoutes, type MeService } from './me.ts';

// T077 — requestAccountDeletion, listMySessions, revokeMySession (e troca de número) contra o OpenAPI.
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

const GW = 'g'.repeat(40);
const S1 = '0190f0a1-0000-7000-8000-0000000000d1';
const C = '0190f0a1-0000-7000-8000-0000000000c9';
const h = (kind = 'consumer') => ({ [GATEWAY_TOKEN_HEADER]: GW, [ACTOR_HEADER]: encodeActor({ kind: kind as 'consumer', subject_id: newId(), session_id: S1, auth_time: 0 }) });

const service: MeService = {
  sessions: async () => [
    { session_id: S1, surface: 'consumer_app', device_name: 'iPhone', country: 'BR', last_used_at: '2026-11-28T12:00:00.000Z', current: true },
    { session_id: newId(), surface: 'consumer_web', device_name: null, country: null, last_used_at: '2026-11-20T12:00:00.000Z', current: false },
  ],
  async revoke(_a, id) {
    if (id === C) throw new AppError('platform.not_found', 404);
  },
  deletionOtp: async () => ({ challenge_id: C, resend_after_seconds: 60 }),
  async deleteAccount(_c, i) {
    if (i.code === '000000') throw new AppError('identity.otp_invalid', 400);
    if (!i.acknowledgeFutureAppointments) throw new AppError('identity.future_appointments', 409, { vars: { count: 2 } });
    return { request_id: newId() };
  },
  startPhoneChange: async () => ({ old_challenge_id: C, new_challenge_id: newId(), resend_after_seconds: 60 }),
  async confirmPhoneChange(_c, i) {
    if (!i.oldCode && !i.birthDate) throw new AppError('identity.phone_change_unverified', 422);
  },
};

async function build() {
  const app = Fastify({ genReqId: () => newId() });
  await app.register(meRoutes, { service, gatewayToken: () => GW });
  return app;
}

describe('contrato do autosserviço', () => {
  it('listMySessions e revokeMySession', async () => {
    const app = await build();
    const r = await app.inject({ url: '/v1/me/sessions', headers: h() });
    expect(conforms('/v1/me/sessions', 'get', 200, r.json())).toBe(true);
    expect(conforms('/v1/me/sessions', 'get', 200, (await app.inject({ url: '/v1/me/sessions', headers: h('staff') })).json())).toBe(true);
    expect((await app.inject({ method: 'DELETE', url: `/v1/me/sessions/${newId()}`, headers: h() })).statusCode).toBe(204);
    const other = await app.inject({ method: 'DELETE', url: `/v1/me/sessions/${C}`, headers: h() });
    expect(other.statusCode).toBe(404);
    expect((await app.inject({ url: '/v1/me/sessions' })).statusCode).toBe(401);
  });

  it('requestAccountDeletion: código, aviso de agendamentos futuros e confirmação', async () => {
    const app = await build();
    const otp = await app.inject({ method: 'POST', url: '/v1/consumer/me/deletion/otp', headers: h() });
    expect(otp.statusCode).toBe(202);
    expect(conforms('/v1/consumer/me/deletion/otp', 'post', 202, otp.json())).toBe(true);
    const future = await app.inject({ method: 'POST', url: '/v1/consumer/me/deletion', headers: h(), payload: { challenge_id: C, code: '123456' } });
    expect(future.statusCode).toBe(409);
    expect(conforms('/v1/consumer/me/deletion', 'post', 409, future.json())).toBe(true);
    expect((await app.inject({ method: 'POST', url: '/v1/consumer/me/deletion', headers: h(), payload: { challenge_id: C, code: '123456', acknowledge_future_appointments: true } })).statusCode).toBe(202);
    expect((await app.inject({ method: 'POST', url: '/v1/consumer/me/deletion', headers: h('staff'), payload: { challenge_id: C, code: '123456' } })).statusCode).toBe(401);
  });

  it('troca de número: início e confirmação', async () => {
    const app = await build();
    const start = await app.inject({ method: 'POST', url: '/v1/consumer/me/phone', headers: h(), payload: { phone: '+5511999990000' } });
    expect(conforms('/v1/consumer/me/phone', 'post', 202, start.json())).toBe(true);
    const bad = await app.inject({ method: 'POST', url: '/v1/consumer/me/phone/confirm', headers: h(), payload: { new_challenge_id: C, new_code: '123456' } });
    expect(bad.statusCode).toBe(422);
    expect((await app.inject({ method: 'POST', url: '/v1/consumer/me/phone/confirm', headers: h(), payload: { new_challenge_id: C, new_code: '123456', old_challenge_id: C, old_code: '654321' } })).statusCode).toBe(204);
  });
});
