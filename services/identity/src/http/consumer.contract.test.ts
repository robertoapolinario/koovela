import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { encodeActor, GATEWAY_TOKEN_HEADER, ACTOR_HEADER } from '@koovela/platform-tenancy';
import type { ConsumerProfileView } from '../consumer/stage2.ts';
import { consumerRoutes, type ConsumerService } from './consumer.ts';

// T033 — getConsumerProfile, updateConsumerProfile e confirmEmail contra packages/contracts/openapi/identity.openapi.yaml.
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

const ME = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e01';
const GW = 'g'.repeat(40);
const profile: ConsumerProfileView = { consumer_id: ME, name: 'Ana', phone_masked: '+55 11 9****-4321', email: null, email_verified: false, cpf_masked: '***.456.789-**', birth_date: '1990-05-01', profile_stage: 1 };
const consumerHeaders = (kind = 'consumer') => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  [ACTOR_HEADER]: encodeActor({ kind: kind as 'consumer', subject_id: ME, session_id: '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e02', auth_time: 1_795_000_000 }),
});

function fake(): ConsumerService & { patches: unknown[] } {
  const patches: unknown[] = [];
  return {
    patches,
    get: async () => profile,
    async update(_id, p) {
      patches.push(p);
      if (p.cpf === '11111111111') throw new AppError('identity.cpf_invalid', 422);
      if (p.birth_date === '2015-01-01') throw new AppError('identity.underage', 422);
      return { ...profile, ...(p.email ? { email: p.email } : {}) };
    },
    async confirmEmail(token) {
      if (token.startsWith('x')) throw new AppError('identity.email_link_invalid', 400);
      return { kind: 'consumer', profile_stage: 2 };
    },
  };
}

async function build() {
  const service = fake();
  const app = Fastify({ genReqId: () => newId() }); // como o runtime core
  await app.register(consumerRoutes, { service, gatewayToken: () => GW });
  return { app, service };
}

describe('contrato do perfil do consumidor', () => {
  it('getConsumerProfile: 200 mascarado; sem ator do gateway → 401; ator de equipe → 401', async () => {
    const { app } = await build();
    const ok = await app.inject({ url: '/v1/consumer/me', headers: consumerHeaders() });
    expect(ok.statusCode).toBe(200);
    expect(conforms('/v1/consumer/me', 'get', 200, ok.json())).toBe(true);
    expect((await app.inject({ url: '/v1/consumer/me' })).statusCode).toBe(401);
    // Ator sem a credencial do gateway (forjado pelo cliente) é ignorado.
    expect((await app.inject({ url: '/v1/consumer/me', headers: { [ACTOR_HEADER]: consumerHeaders()[ACTOR_HEADER] } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/v1/consumer/me', headers: consumerHeaders('staff') })).statusCode).toBe(401);
  });

  it('updateConsumerProfile: 200; CPF recusado e menor → 422 em Problem Details; campo extra → 400', async () => {
    const { app, service } = await build();
    const ok = await app.inject({ method: 'PATCH', url: '/v1/consumer/me', headers: consumerHeaders(), payload: { email: 'ana@exemplo.com.br' } });
    expect(ok.statusCode).toBe(200);
    expect(conforms('/v1/consumer/me', 'patch', 200, ok.json())).toBe(true);
    expect(service.patches[0]).toEqual({ email: 'ana@exemplo.com.br' });
    for (const payload of [{ cpf: '11111111111' }, { birth_date: '2015-01-01' }]) {
      const r = await app.inject({ method: 'PATCH', url: '/v1/consumer/me', headers: consumerHeaders(), payload });
      expect(r.statusCode).toBe(422);
      expect(conforms('/v1/consumer/me', 'patch', 422, r.json())).toBe(true);
    }
    expect((await app.inject({ method: 'PATCH', url: '/v1/consumer/me', headers: consumerHeaders(), payload: { profile_stage: 2 } })).statusCode).toBe(400);
  });

  it('confirmEmail: 200; link inválido → 400', async () => {
    const { app } = await build();
    const ok = await app.inject({ method: 'POST', url: '/v1/auth/email/confirm', payload: { token: 't'.repeat(43) } });
    expect(conforms('/v1/auth/email/confirm', 'post', 200, ok.json())).toBe(true);
    const bad = await app.inject({ method: 'POST', url: '/v1/auth/email/confirm', payload: { token: 'x'.repeat(43) } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ code: 'identity.email_link_invalid' });
  });
});
