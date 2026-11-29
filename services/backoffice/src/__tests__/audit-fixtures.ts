import { AUDIT_EVENT, toAuditRecord, type AuditEntry } from '@koovela/platform-audit';
import { createEnvelope, envelopeSchema, newId, type Envelope } from '@koovela/platform-outbox';

/** Envelope do canal `audit.records` como o relay de um domínio publicaria (spec 004, testes). */
export function auditEnvelope(domain: string, o: Partial<AuditEntry> = {}): Envelope {
  const e: AuditEntry = {
    category: 'tenant_admin',
    action: 'team.invite',
    result: 'allowed',
    actor: { id: newId(), profile: 'owner' },
    tenantId: '0190f0a1-0000-7000-8000-00000000000a',
    ip: '203.0.113.7',
    requestId: newId(),
    correlationId: newId(),
    ...o,
  };
  const record = toAuditRecord(domain, e);
  const base = createEnvelope({ event_type: AUDIT_EVENT, data: { source_domain: domain, record } as never, correlation_id: record.correlation_id, actor: { type: 'user', id: record.actor.id }, tenant_id: record.tenant_id ?? null });
  return envelopeSchema.parse({ ...base, event_id: record.audit_id }) as Envelope;
}
