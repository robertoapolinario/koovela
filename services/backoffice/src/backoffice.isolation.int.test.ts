import { randomBytes } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ServerFlags, type FlagSnapshot } from '@koovela/platform-flags';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { assertIsolation, isolationCases, isolationTenants, runIsolationMatrix } from '@koovela/testing-isolation';
import { auditEnvelope } from './__tests__/audit-fixtures.ts';
import { startBackoffice, type BackofficeEnv } from './__tests__/backoffice-env.ts';
import { AuditIngestRejected, ingestRecord } from './audit/ingest.ts';
import { openBackofficeCrypto } from './crypto.ts';
import { registerBackofficeIsolationCases } from './isolation.cases.ts';
import { backofficePlugin } from './plugin.ts';

// T066 — isolamento do `backoffice` (REQ-TEN-044, REQ-AUD-015, REQ-FLG-004).
const GW = 'g'.repeat(40);
let env: BackofficeEnv;
let core: FastifyInstance;
let flags: ServerFlags;
const include = new Set<string>();
const snapshot = (): FlagSnapshot => ({
  version: `v${include.size}`,
  environment: 'test',
  flags: {
    'platform.example_banner': { type: 'release', safe_value: false, client: true, state: 'active', config: { default: false, include: [...include] } },
    'payments.checkout_kill': { type: 'kill_switch', safe_value: true, client: true, state: 'active', config: { default: true } },
    'discovery.home_tab': { type: 'release', safe_value: false, client: true, state: 'active', config: { default: false } },
  },
});

beforeAll(async () => {
  env = await startBackoffice();
  const crypto = await openBackofficeCrypto(env.db, randomBytes(32));
  core = Fastify({ genReqId: () => newId() });
  await core.register(backofficePlugin, { db: env.db, gatewayToken: GW, snapshots: false, sealWriter: { write: async () => 's3://x' }, environment: 'test', exportStore: { put: async () => '', get: async () => Buffer.alloc(0) }, maxSyncDays: 90, crypto: async () => crypto });
  // Avaliação como a borda faz (GET /v1/flags, testada em services/gateway/src/plugins/flags.test.ts):
  // o tenant é o da credencial; qualquer tenant_id do cliente é ignorado.
  flags = new ServerFlags({ get: async () => snapshot() });
  registerBackofficeIsolationCases({
    async tenantAudit(tenantId, query) {
      const r = await core.inject({
        url: `/v1/tenant/audit/records?from=2026-01-01T00:00:00Z&to=2027-01-01T00:00:00Z${query ? `&${query}` : ''}`,
        headers: { [GATEWAY_TOKEN_HEADER]: GW, [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, tenant_id: tenantId }), [ROLES_HEADER]: 'owner', [TENANT_HEADER]: tenantId },
      });
      return { status: r.statusCode, body: r.json() };
    },
    async seedRecord(tenantId) {
      const e = auditEnvelope('identity', { tenantId, occurredAt: new Date('2026-11-20T10:00:00Z') });
      await ingestRecord(env.db, e);
      return e.event_id;
    },
    async flagsAs(credentialTenant) {
      await flags.refresh();
      return flags.evaluateAll({ tenantId: credentialTenant }, { clientOnly: true });
    },
    enableExampleFor: async (tenantId) => void include.add(tenantId),
  });
}, 180_000);
afterAll(async () => {
  await core?.close();
  await env?.stop();
});

describe('isolamento do backoffice', () => {
  it('trilha e flags do tenant A não alcançam o tenant B', async () => {
    expect(isolationCases().filter((c) => c.domain === 'backoffice')).toHaveLength(2);
    const results = await runIsolationMatrix();
    console.table(results);
    assertIsolation(results);
  });

  it('tenant_id mandado pelo cliente na trilha é recusado (o tenant é só o da credencial)', async () => {
    const { a, b } = isolationTenants();
    const r = await core.inject({
      url: `/v1/tenant/audit/records?from=2026-01-01T00:00:00Z&to=2027-01-01T00:00:00Z&tenant_id=${b.tenant_id}`,
      headers: { [GATEWAY_TOKEN_HEADER]: GW, [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, tenant_id: a.tenant_id }), [ROLES_HEADER]: 'owner', [TENANT_HEADER]: a.tenant_id },
    });
    expect(r.statusCode).toBe(400);
  });

  it('o ingestor nunca grava registro do tenant A com o tenant_id de B', async () => {
    const { a, b } = isolationTenants();
    const e = auditEnvelope('identity', { tenantId: a.tenant_id });
    await expect(ingestRecord(env.db, { ...e, tenant_id: b.tenant_id })).rejects.toBeInstanceOf(AuditIngestRejected);
  });
});
