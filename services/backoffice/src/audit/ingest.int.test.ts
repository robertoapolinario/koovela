import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUDIT_EVENT, auditIdFor, toAuditRecord, type AuditEntry } from '@koovela/platform-audit';
import { createEnvelope, envelopeSchema, newId, type Envelope } from '@koovela/platform-outbox';
import { binToUuid } from '@koovela/platform-tenancy';
import { startBackoffice, type BackofficeEnv } from '../__tests__/backoffice-env.ts';
import { AuditIngestRejected, ingestRecord } from './ingest.ts';

// T015 — a mesma chave de idempotência gera um só audit_id e o ingestor nunca duplica (REQ-AUD-004);
// seq contínuo e cadeia; tenant do registro igual ao do envelope (REQ-AUD-015).
let env: BackofficeEnv;
beforeAll(async () => {
  env = await startBackoffice();
}, 180_000);
afterAll(async () => env?.stop());

const T = '0190f0a1-0000-7000-8000-00000000000a';
const entry = (o: Partial<AuditEntry> = {}): AuditEntry => ({
  category: 'tenant_admin',
  action: 'team.invite',
  result: 'allowed',
  actor: { id: '0190f0a1-0000-7000-8000-0000000000a1', profile: 'owner' },
  tenantId: T,
  ip: '2001:db8::7',
  requestId: newId(),
  correlationId: newId(),
  ...o,
});
function envelopeOf(domain: string, e: AuditEntry): Envelope {
  const record = toAuditRecord(domain, e);
  const base = createEnvelope({ event_type: AUDIT_EVENT, data: { source_domain: domain, record } as never, correlation_id: record.correlation_id, actor: { type: 'user', id: record.actor.id }, tenant_id: record.tenant_id ?? null });
  return envelopeSchema.parse({ ...base, event_id: record.audit_id }) as Envelope;
}

describe('ingestor da trilha', () => {
  it('mesma chave → mesmo audit_id; a segunda entrega não duplica', async () => {
    const e = entry({ idempotencyKey: 'convite-42' });
    const a = envelopeOf('identity', e);
    const b = envelopeOf('identity', { ...e, requestId: newId() });
    expect(a.event_id).toBe(b.event_id);
    expect(a.event_id).toBe(auditIdFor('identity', 'team.invite', 'convite-42'));
    expect(await ingestRecord(env.db, a)).toBe('appended');
    expect(await ingestRecord(env.db, a)).toBe('duplicate');
    expect(await ingestRecord(env.db, b)).toBe('duplicate');
    const rows = await env.db.selectFrom('backoffice_audit_log').select(['audit_id']).execute();
    expect(rows.filter((r) => binToUuid(r.audit_id) === a.event_id)).toHaveLength(1);
  });

  it('seq contínuo e cada registro encadeado ao anterior', async () => {
    for (let i = 0; i < 5; i++) await ingestRecord(env.db, envelopeOf('tenancy', entry({ category: 'management', action: 'ops.tenancy.action', actor: { id: newId(), profile: 'sre' } })));
    const rows = await env.db.selectFrom('backoffice_audit_log').select(['seq', 'prev_hash', 'hash']).orderBy('seq').execute();
    rows.forEach((r, i) => expect(Number(r.seq)).toBe(i + 1));
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.prev_hash.equals(rows[i - 1]!.hash)).toBe(true);
    const head = await env.db.selectFrom('backoffice_audit_head').selectAll().executeTakeFirstOrThrow();
    expect(Number(head.last_seq)).toBe(rows.length);
  });

  it('entregas simultâneas não furam a sequência (único escritor)', async () => {
    const before = Number((await env.db.selectFrom('backoffice_audit_head').select('last_seq').executeTakeFirstOrThrow()).last_seq);
    await Promise.all(Array.from({ length: 12 }, () => ingestRecord(env.db, envelopeOf('identity', entry()))));
    const seqs = (await env.db.selectFrom('backoffice_audit_log').select('seq').where('seq', '>', before).orderBy('seq').execute()).map((r) => Number(r.seq));
    expect(seqs).toEqual(Array.from({ length: 12 }, (_, i) => before + i + 1));
  });

  it('recusa registro com tenant diferente do envelope ou com dado pessoal', async () => {
    const ok = envelopeOf('identity', entry());
    await expect(ingestRecord(env.db, { ...ok, tenant_id: '0190f0a1-0000-7000-8000-00000000000b' })).rejects.toBeInstanceOf(AuditIngestRejected);
    const bad = envelopeOf('identity', entry());
    (bad.data as { record: { details?: unknown } }).record.details = { email: 'ana@exemplo.com.br' };
    await expect(ingestRecord(env.db, bad)).rejects.toBeInstanceOf(AuditIngestRejected);
  });
});
