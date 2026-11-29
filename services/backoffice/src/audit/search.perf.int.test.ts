import { performance } from 'node:perf_hooks';
import { randomBytes } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db as open } from '@koovela/migrations';
import { newId } from '@koovela/platform-outbox';
import { startBackoffice, type BackofficeEnv } from '../__tests__/backoffice-env.ts';
import { openBackofficeCrypto } from '../crypto.ts';
import { searchAudit, type SearchDeps, type Viewer } from './search.ts';

/**
 * T043 — pesquisa de 90 dias em ≤ 5 s p95 com 10 milhões de registros sintéticos (REQ-AUD-022, SC-003).
 * Pesado (gera os registros por SQL, alguns minutos): roda com `AUDIT_PERF=1`, fora do PR; o resultado
 * vai para a validação da spec (T065). Sem a variável, o teste é pulado.
 */
const RECORDS = 10_000_000;
const TENANTS = 1_000;
let env: BackofficeEnv;
let deps: SearchDeps;
const tenants = Array.from({ length: TENANTS }, () => newId());

describe.skipIf(!process.env.AUDIT_PERF)('desempenho da pesquisa da trilha', () => {
  beforeAll(async () => {
    env = await startBackoffice();
    const crypto = await openBackofficeCrypto(env.db, randomBytes(32));
    deps = { db: env.db, crypto: async () => crypto, maxSyncDays: 90 };
    const root = open(env.admin, 'koovela_platform', 2) as unknown as Kysely<unknown>;
    await sql`SET SESSION cte_max_recursion_depth = 20000000`.execute(root);
    await sql`CREATE TEMPORARY TABLE perf_tenant (i INT PRIMARY KEY, id BINARY(16))`.execute(root);
    for (let i = 0; i < tenants.length; i += 500) {
      const chunk = tenants.slice(i, i + 500).map((t, j) => sql`(${i + j}, ${Buffer.from(t.replace(/-/g, ''), 'hex')})`);
      await sql`INSERT INTO perf_tenant VALUES ${sql.join(chunk)}`.execute(root);
    }
    // Um ano de registros, espalhados por 1.000 tenants e algumas ações; seq contínuo.
    await sql.raw(`INSERT INTO backoffice_audit_log
      (seq, audit_id, prev_hash, hash, occurred_at, ingested_at, category, action, result, actor_id, actor_profile, tenant_id, support_session_id, target_type, target_id, justification, ip, request_id, correlation_id, source_domain, details)
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${RECORDS})
      SELECT i, UNHEX(MD5(i)), UNHEX(SHA2(i - 1, 256)), UNHEX(SHA2(i, 256)),
        TIMESTAMPADD(SECOND, FLOOR(i * 31536000 / ${RECORDS}), '2025-12-01 00:00:00'),
        TIMESTAMPADD(SECOND, FLOOR(i * 31536000 / ${RECORDS}) + 2, '2025-12-01 00:00:00'),
        ELT(1 + i % 4, 'tenant_admin', 'financial', 'support', 'management'),
        ELT(1 + i % 5, 'team.invite', 'payment.refund', 'support_session.open', 'ops.tenancy.action', 'nfse.issue'),
        IF(i % 17 = 0, 'denied', 'allowed'),
        UNHEX(MD5(i % 5000)), 'owner', (SELECT id FROM perf_tenant WHERE perf_tenant.i = n.i % ${TENANTS}),
        NULL, 'tenant', NULL, NULL, NULL, UNHEX(MD5(CONCAT('r', i))), UNHEX(MD5(CONCAT('c', i))), 'identity', '{}'
      FROM n`).execute(root);
    await sql`UPDATE backoffice_audit_head SET last_seq = ${RECORDS}`.execute(root);
    await sql`ANALYZE TABLE backoffice_audit_log`.execute(root);
    await root.destroy();
  }, 3_600_000);
  afterAll(async () => env?.stop());

  it('90 dias por tenant, ator e ação: p95 ≤ 5 s', async () => {
    const sre: Viewer = { accountId: newId(), profile: 'sre', ip: '203.0.113.1', requestId: newId(), correlationId: newId() };
    const window = { from: '2026-08-01T00:00:00Z', to: '2026-10-30T00:00:00Z' };
    const samples: number[] = [];
    for (let k = 0; k < 20; k++) {
      const filters = [{ tenant_id: tenants[k * 37] }, { action: 'payment.refund' }, { category: 'financial' as const, result: 'denied' as const }, {}][k % 4];
      const t0 = performance.now();
      const out = await searchAudit(deps, sre, { ...window, ...filters });
      samples.push(performance.now() - t0);
      expect(out.kind).toBe('page');
    }
    samples.sort((a, b) => a - b);
    expect(samples[Math.floor(samples.length * 0.95)]).toBeLessThanOrEqual(5_000);
  }, 600_000);
});
