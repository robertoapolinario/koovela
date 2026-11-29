import { randomBytes } from 'node:crypto';
import { CreateBucketCommand } from '@aws-sdk/client-s3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { AUDIT_S3_CREDENTIALS, startAuditS3 } from '@koovela/testing/containers';
import { auditEnvelope } from '../__tests__/audit-fixtures.ts';
import { startBackoffice, type BackofficeEnv } from '../__tests__/backoffice-env.ts';
import { openBackofficeCrypto, type BackofficeCrypto } from '../crypto.ts';
import { downloadExport, requestExport, runPendingExports, s3ExportStore, type ExportStore } from './export.ts';
import { ingestRecord } from './ingest.ts';
import { s3Client } from './seal-writer.ts';
import type { Viewer } from './search.ts';

// T046 — exportação: justificativa obrigatória, CSV + prova, arquivo cifrado no bucket, link de 24 h
// (REQ-AUD-025; data-model.md `backoffice_audit_query.justification`, `backoffice_audit_query.expires_at`).
let env: BackofficeEnv;
let s3: Awaited<ReturnType<typeof startAuditS3>>;
let store: ExportStore;
let crypto: BackofficeCrypto;
const sre: Viewer = { accountId: newId(), profile: 'sre', ip: '203.0.113.1', requestId: newId(), correlationId: newId() };
const now = new Date('2026-11-22T12:00:00Z');

beforeAll(async () => {
  [env, s3] = await Promise.all([startBackoffice(), startAuditS3()]);
  const client = s3Client({ endpoint: s3.endpoint(), bucket: 'exports', ...AUDIT_S3_CREDENTIALS });
  await client.send(new CreateBucketCommand({ Bucket: 'exports' }));
  store = s3ExportStore(client, 'exports');
  crypto = await openBackofficeCrypto(env.db, randomBytes(32));
  for (let i = 0; i < 3; i++) await ingestRecord(env.db, auditEnvelope('identity', { occurredAt: new Date(`2026-11-22T0${i}:00:00Z`) }), new Date(`2026-11-22T0${i}:00:01Z`));
}, 240_000);
afterAll(async () => {
  await env?.stop();
  await s3?.stop();
});

const deps = (at = now) => ({ db: env.db, crypto: async () => crypto, maxSyncDays: 90, now: () => at, store, environment: 'test' });
const range = { from: '2026-11-22T00:00:00Z', to: '2026-11-23T00:00:00Z' };

describe('exportação da trilha', () => {
  it('sem justificativa é recusada', async () => {
    await expect(requestExport(deps(), sre, range, 'curta')).rejects.toMatchObject({ code: 'audit.justification_required' });
  });

  it('gera CSV e prova cifrados, baixa só quem pediu e expira em 24 h', async () => {
    const q = await requestExport(deps(), sre, range, 'Auditoria interna do trimestre');
    expect(q).toMatchObject({ status: 'pending', expires_at: '2026-11-23T12:00:00.000Z' });
    await runPendingExports(deps());
    const row = await env.db.selectFrom('backoffice_audit_query').selectAll().executeTakeFirstOrThrow();
    expect(row.status).toBe('ready');
    const raw = await store.get(String(row.result_uri).replace('s3://exports/', ''));
    expect(raw.toString('utf8')).not.toContain('team.invite');
    const file = await downloadExport({ db: env.db, store, crypto: async () => crypto, now: () => now }, sre, q.query_id);
    expect(file.csv.split('\n')).toHaveLength(4);
    expect(file.csv).toContain('team.invite');
    expect((file.proof as { records: unknown[] }).records).toHaveLength(3);
    await expect(downloadExport({ db: env.db, store, crypto: async () => crypto, now: () => now }, { ...sre, accountId: newId() }, q.query_id)).rejects.toMatchObject({ status: 404 });
    const later = new Date(now.getTime() + 25 * 3_600_000);
    await runPendingExports(deps(later));
    await expect(downloadExport({ db: env.db, store, crypto: async () => crypto, now: () => later }, sre, q.query_id)).rejects.toMatchObject({ status: 404 });
    const expired = await env.db.selectFrom('backoffice_audit_query').select(['status', 'result_uri', 'result_key']).executeTakeFirstOrThrow();
    expect(expired).toEqual({ status: 'expired', result_uri: null, result_key: null });
  });
});
