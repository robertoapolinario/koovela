import { CreateBucketCommand, DeleteObjectCommand, GetObjectCommand, ListObjectVersionsCommand, PutObjectLockConfigurationCommand } from '@aws-sdk/client-s3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUDIT_S3_CREDENTIALS, startAuditS3 } from '@koovela/testing/containers';
import { auditEnvelope } from '../__tests__/audit-fixtures.ts';
import { startBackoffice, type BackofficeEnv } from '../__tests__/backoffice-env.ts';
import { ingestRecord } from './ingest.ts';
import { s3Client, s3SealWriter } from './seal-writer.ts';
import { sealPending, verifyDay } from './verify.ts';

// T024 — selo no bucket com object lock (fora do banco e da OCI); falha → nova tentativa e contagem de
// tentativas (data-model.md `backoffice_audit_seal.status`, `backoffice_audit_seal.attempts`; REQ-AUD-012).
let env: BackofficeEnv;
let s3: Awaited<ReturnType<typeof startAuditS3>>;
beforeAll(async () => {
  [env, s3] = await Promise.all([startBackoffice(), startAuditS3()]);
  const client = s3Client({ endpoint: s3.endpoint(), bucket: 'seals', ...AUDIT_S3_CREDENTIALS });
  await client.send(new CreateBucketCommand({ Bucket: 'seals', ObjectLockEnabledForBucket: true }));
  await client.send(new PutObjectLockConfigurationCommand({ Bucket: 'seals', ObjectLockConfiguration: { ObjectLockEnabled: 'Enabled', Rule: { DefaultRetention: { Mode: 'COMPLIANCE', Days: 1825 } } } }));
}, 240_000);
afterAll(async () => {
  await env?.stop();
  await s3?.stop();
});

const cfg = (bucket: string) => ({ endpoint: s3.endpoint(), bucket, ...AUDIT_S3_CREDENTIALS });

describe('selo diário', () => {
  it('grava o selo no bucket com object lock e ninguém apaga', async () => {
    for (let i = 0; i < 3; i++) await ingestRecord(env.db, auditEnvelope('identity'), new Date(`2026-11-10T08:00:0${i}Z`));
    const r = await verifyDay({ db: env.db, writer: s3SealWriter(cfg('seals')), environment: 'test', now: () => new Date('2026-11-11T01:00:00Z') }, '2026-11-10');
    expect(r).toMatchObject({ status: 'written', record_count: 3, external_uri: 's3://seals/seals/test/2026-11-10.json' });
    const client = s3Client(cfg('seals'));
    const obj = await client.send(new GetObjectCommand({ Bucket: 'seals', Key: 'seals/test/2026-11-10.json' }));
    const body = JSON.parse(await (obj.Body as { transformToString(): Promise<string> }).transformToString());
    expect(body).toMatchObject({ seal_date: '2026-11-10', record_count: 3, merkle_root: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const versions = await client.send(new ListObjectVersionsCommand({ Bucket: 'seals', Prefix: 'seals/test/2026-11-10.json' }));
    const versionId = versions.Versions?.[0]?.VersionId;
    await expect(client.send(new DeleteObjectCommand({ Bucket: 'seals', Key: 'seals/test/2026-11-10.json', VersionId: versionId }))).rejects.toMatchObject({ name: 'AccessDenied' });
  });

  it('armazenamento fora do ar: selo falha, conta a tentativa e a tarefa horária grava depois', async () => {
    await ingestRecord(env.db, auditEnvelope('identity'), new Date('2026-11-12T08:00:00Z'));
    const now = () => new Date('2026-11-13T01:00:00Z');
    const down = await verifyDay({ db: env.db, writer: s3SealWriter(cfg('bucket-que-nao-existe')), environment: 'test', now }, '2026-11-12');
    expect(down.status).toBe('failed');
    expect(await sealPending({ db: env.db, writer: s3SealWriter(cfg('seals')), environment: 'test', now: () => new Date('2026-11-13T02:00:00Z') })).toBeGreaterThan(0);
    const seal = await env.db.selectFrom('backoffice_audit_seal').select(['status', 'attempts']).where('seal_date', '=', '2026-11-12').executeTakeFirstOrThrow();
    expect(seal).toEqual({ status: 'written', attempts: 2 });
  });
});
