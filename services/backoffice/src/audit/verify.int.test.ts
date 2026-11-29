import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditEnvelope } from '../__tests__/audit-fixtures.ts';
import { startBackoffice, type BackofficeEnv } from '../__tests__/backoffice-env.ts';
import { ingestRecord } from './ingest.ts';
import type { SealWriter } from './seal-writer.ts';
import { verifyDay } from './verify.ts';

// T022 — alterar, remover e reordenar registros diretamente no banco é detectado pela verificação,
// apontando o primeiro seq inconsistente (REQ-AUD-011, SC-002; US2 cenário 4).
let env: BackofficeEnv;
const written: string[] = [];
const writer: SealWriter = { write: async (key) => (written.push(key), `s3://teste/${key}`) };
beforeAll(async () => {
  env = await startBackoffice();
}, 180_000);
afterAll(async () => env?.stop());

const root = () => env.root as never as import('kysely').Kysely<unknown>;
async function day(date: string, n: number): Promise<number[]> {
  const seqs: number[] = [];
  for (let i = 0; i < n; i++) {
    await ingestRecord(env.db, auditEnvelope('identity'), new Date(`${date}T10:00:0${i}.000Z`));
    const head = await env.db.selectFrom('backoffice_audit_head').select('last_seq').executeTakeFirstOrThrow();
    seqs.push(Number(head.last_seq));
  }
  return seqs;
}
const deps = { db: () => env.db, writer, environment: 'test' };
const verify = (date: string) => verifyDay({ db: deps.db(), writer: deps.writer, environment: deps.environment, now: () => new Date(`${date}T23:59:00Z`) }, date);

describe('integridade da trilha', () => {
  it('cadeia íntegra: verifica, sela o dia e grava o selo fora do banco', async () => {
    const seqs = await day('2026-11-01', 4);
    const r = await verify('2026-11-01');
    expect(r).toMatchObject({ first_seq: seqs[0], last_seq: seqs[3], record_count: 4, broken_seq: null, status: 'written' });
    expect(written).toContain('seals/test/2026-11-01.json');
  });

  it('alteração direta (como root) aponta exatamente aquele seq', async () => {
    const seqs = await day('2026-11-02', 5);
    await sql`UPDATE koovela_platform.backoffice_audit_log SET justification = 'adulterado' WHERE seq = ${seqs[2]}`.execute(root());
    const r = await verify('2026-11-02');
    expect(r).toMatchObject({ broken_seq: seqs[2], reason: 'hash_mismatch' });
    expect(r.status).not.toBe('written');
  });

  it('remoção aponta o primeiro seq depois do buraco', async () => {
    const seqs = await day('2026-11-03', 5);
    await sql`DELETE FROM koovela_platform.backoffice_audit_log WHERE seq = ${seqs[1]}`.execute(root());
    expect(await verify('2026-11-03')).toMatchObject({ broken_seq: seqs[1], reason: 'seq_gap' });
  });

  it('troca de ordem (conteúdo de dois registros trocado) é detectada no primeiro deles', async () => {
    const seqs = await day('2026-11-04', 5);
    const a = seqs[1] as number;
    const b = seqs[2] as number;
    await sql`UPDATE koovela_platform.backoffice_audit_log t1 JOIN koovela_platform.backoffice_audit_log t2 ON t1.seq = ${a} AND t2.seq = ${b} SET t1.audit_id = t2.audit_id, t2.audit_id = t1.audit_id, t1.request_id = t2.request_id, t2.request_id = t1.request_id`.execute(root());
    expect(await verify('2026-11-04')).toMatchObject({ broken_seq: a, reason: 'hash_mismatch' });
  });

  it('remoção do último registro do dia aparece pelo dia seguinte', async () => {
    const seqs = await day('2026-11-05', 3);
    await day('2026-11-06', 2);
    await sql`DELETE FROM koovela_platform.backoffice_audit_log WHERE seq = ${seqs[2]}`.execute(root());
    expect((await verify('2026-11-05')).broken_seq).toBe(seqs[1]);
  });

  it('a quebra vira evento backoffice.audit_chain.broken.v1', async () => {
    const out = await env.db.selectFrom('backoffice_outbox').select('event_type').where('event_type', '=', 'backoffice.audit_chain.broken.v1').execute();
    expect(out.length).toBeGreaterThanOrEqual(3);
  });
});
