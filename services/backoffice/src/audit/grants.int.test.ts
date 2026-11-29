import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditEnvelope } from '../__tests__/audit-fixtures.ts';
import { startBackoffice, type BackofficeEnv } from '../__tests__/backoffice-env.ts';
import { ingestRecord } from './ingest.ts';

// T023 — a trilha só aceita inclusão: UPDATE e DELETE recusados para o usuário do domínio e para
// qualquer outro usuário de aplicação (REQ-AUD-010; US2 cenário 1).
let env: BackofficeEnv;
beforeAll(async () => {
  env = await startBackoffice();
  await ingestRecord(env.db, auditEnvelope('identity'));
}, 180_000);
afterAll(async () => env?.stop());

describe('permissões da trilha', () => {
  it('svc_backoffice: INSERT e SELECT; UPDATE e DELETE recusados', async () => {
    expect(await env.db.selectFrom('backoffice_audit_log').select('seq').execute()).toHaveLength(1);
    await expect(sql`UPDATE backoffice_audit_log SET justification = 'x' WHERE seq = 1`.execute(env.db)).rejects.toThrow(/command denied/i);
    await expect(sql`DELETE FROM backoffice_audit_log WHERE seq = 1`.execute(env.db)).rejects.toThrow(/command denied/i);
  });

  it('nenhum outro usuário de aplicação (svc_*) tem acesso à trilha', async () => {
    const r = await sql<{ GRANTEE: string; PRIVILEGE_TYPE: string }>`
      SELECT GRANTEE, PRIVILEGE_TYPE FROM information_schema.TABLE_PRIVILEGES
      WHERE TABLE_SCHEMA = 'koovela_platform' AND TABLE_NAME = 'backoffice_audit_log'`.execute(env.root);
    const roles = await sql<{ FROM_USER: string; TO_USER: string }>`SELECT FROM_USER, TO_USER FROM mysql.role_edges`.execute(env.root);
    const privileges = r.rows.map((x) => `${x.GRANTEE}:${x.PRIVILEGE_TYPE}`);
    expect(privileges.filter((p) => /UPDATE|DELETE|DROP|ALTER/.test(p))).toEqual([]);
    expect(new Set(r.rows.map((x) => x.GRANTEE.replace(/'/g, '').split('@')[0]))).toEqual(new Set(['r_backoffice']));
    expect(roles.rows.filter((e) => e.FROM_USER === 'r_backoffice').map((e) => e.TO_USER)).toEqual(['svc_backoffice']);
  });
});
