import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify from 'fastify';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER } from '@koovela/platform-tenancy';
import { flagsRoutes, type FlagsService } from './flags.ts';

// T050 — listFlags, listFlagVersions, changeFlag e revertFlag contra o OpenAPI (evaluateFlagsForClient
// é da borda: services/gateway/src/plugins/flags.test.ts).
const contracts = fileURLToPath(new URL('../../../../packages/contracts/', import.meta.url));
type Op = { responses: Record<string, { content?: Record<string, { schema: unknown }> }> };
const openapi = parse(readFileSync(`${contracts}openapi/backoffice-audit-flags.openapi.yaml`, 'utf8')) as { paths: Record<string, Record<string, Op>>; components: unknown };
const ajv = new Ajv2020({ strict: false });
addFormats.default(ajv);
ajv.addSchema(JSON.parse(readFileSync(`${contracts}schemas/problem-details.schema.json`, 'utf8')), 'problem');
ajv.addSchema({ $id: 'doc', components: openapi.components });
const conforms = (path: string, method: string, status: number, body: unknown) => {
  const schema = status >= 400 ? { $ref: 'problem' } : openapi.paths[path]?.[method]?.responses[String(status)]?.content?.['application/json']?.schema;
  const v = ajv.compile(JSON.parse(JSON.stringify(schema).replace(/"#\/components/g, '"doc#/components')) as object);
  return v(body) ? true : JSON.stringify(v.errors);
};
const GW = 'g'.repeat(40);
const h = (roles = 'sre', ifMatch?: string) => ({ [GATEWAY_TOKEN_HEADER]: GW, [ACTOR_HEADER]: encodeActor({ kind: 'platform_admin', subject_id: newId(), session_id: newId(), auth_time: 0 }), [ROLES_HEADER]: roles, ...(ifMatch ? { 'if-match': ifMatch } : {}) });
const KEY = 'platform.example_banner';
const service: FlagsService = {
  list: async () => [{ flag_key: KEY, type: 'release', description: 'Faixa de exemplo', owner: 'sre', safe_value: false, remove_by: '2027-03-31', state: 'active', version: 3, last_evaluated_at: null, client: true, environments: { production: { config: { default: false, include: [newId()] }, affected_tenants: 1 } } }],
  versions: async () => [{ version: 3, environment: 'production', config: { default: false }, author_id: newId(), justification: 'piloto com um tenant', created_at: '2026-11-29T10:00:00.000Z', reverted_from: null }],
  async change(_v, i) {
    if (i.ifMatch !== 3) throw new AppError('flags.version_conflict', 409);
    return { flag_key: KEY, version: i.dryRun ? 3 : 4, affected_tenants: 7, dry_run: Boolean(i.dryRun) };
  },
  revert: async () => ({ flag_key: KEY, version: 5, affected_tenants: 1, dry_run: false }),
};

async function build() {
  const app = Fastify({ genReqId: () => newId() });
  await app.register(flagsRoutes, { service, gatewayToken: () => GW });
  return app;
}

describe('contrato das flags', () => {
  it('listFlags e listFlagVersions; só SRE', async () => {
    const app = await build();
    expect(conforms('/v1/admin/flags', 'get', 200, (await app.inject({ url: '/v1/admin/flags', headers: h() })).json())).toBe(true);
    expect(conforms('/v1/admin/flags/{flag_key}/versions', 'get', 200, (await app.inject({ url: `/v1/admin/flags/${KEY}/versions`, headers: h() })).json())).toBe(true);
    expect((await app.inject({ url: '/v1/admin/flags', headers: h('support') })).statusCode).toBe(403);
  });

  it('changeFlag: dry_run, versão atual, If-Match antigo → 409, sem If-Match → 400', async () => {
    const app = await build();
    const payload = { environment: 'production', config: { default: true }, justification: 'liberado para todos' };
    const dry = await app.inject({ method: 'PUT', url: `/v1/admin/flags/${KEY}`, headers: h('sre', '"3"'), payload: { ...payload, dry_run: true } });
    expect(conforms('/v1/admin/flags/{flag_key}', 'put', 200, dry.json())).toBe(true);
    expect(dry.json()).toMatchObject({ dry_run: true, affected_tenants: 7 });
    expect((await app.inject({ method: 'PUT', url: `/v1/admin/flags/${KEY}`, headers: h('sre', '"3"'), payload })).json()).toMatchObject({ version: 4 });
    const stale = await app.inject({ method: 'PUT', url: `/v1/admin/flags/${KEY}`, headers: h('sre', '"2"'), payload });
    expect(stale.statusCode).toBe(409);
    expect(conforms('/v1/admin/flags/{flag_key}', 'put', 409, stale.json())).toBe(true);
    expect((await app.inject({ method: 'PUT', url: `/v1/admin/flags/${KEY}`, headers: h('sre'), payload })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: `/v1/admin/flags/${KEY}`, headers: h('sre', '"3"'), payload: { ...payload, justification: 'x' } })).statusCode).toBe(400);
  });

  it('revertFlag', async () => {
    const app = await build();
    const r = await app.inject({ method: 'POST', url: `/v1/admin/flags/${KEY}/revert`, headers: h('sre', '"4"'), payload: { to_version: 3, justification: 'voltar ao piloto' } });
    expect(conforms('/v1/admin/flags/{flag_key}/revert', 'post', 200, r.json())).toBe(true);
  });
});
