import { describe, expect, it } from 'vitest';
import { envelopeSchema } from '@koovela/platform-outbox';
import { AUDIT_EVENT, AUDIT_EXCHANGE, auditIdFor, AuditRecordInvalid, record, toAuditRecord, type AuditEntry } from './record.ts';

// T007 — audit.record(tx, …): outbox do próprio domínio, formato audit-record.v1, audit_id
// determinístico pela chave de idempotência e recusa de dado pessoal (REQ-AUD-002/004/014).
const ACTOR = '0190f0a1-0000-7000-8000-0000000000a1';
const T = '0190f0a1-0000-7000-8000-00000000000a';
const base: AuditEntry = {
  category: 'tenant_admin',
  action: 'team.invite',
  result: 'allowed',
  actor: { id: ACTOR, profile: 'owner' },
  tenantId: T,
  target: { type: 'invitation', id: '0190f0a1-0000-7000-8000-0000000000b1' },
  ip: '203.0.113.7',
  requestId: '0190f0a1-0000-7000-8000-0000000000c1',
  correlationId: '0190f0a1-0000-7000-8000-0000000000c2',
};

function fakeTrx() {
  const rows: { table: string; ignore: boolean; values: Record<string, string> }[] = [];
  const trx = {
    insertInto(table: string) {
      let ignore = false;
      const b = {
        ignore() {
          ignore = true;
          return b;
        },
        values(values: Record<string, string>) {
          return { execute: async () => void rows.push({ table, ignore, values }) };
        },
      };
      return b;
    },
  };
  return { trx: trx as never, rows };
}

describe('audit.record', () => {
  it('grava no outbox do próprio domínio, na transação, com envelope válido e exchange audit.records', async () => {
    const { trx, rows } = fakeTrx();
    const id = await record(trx, 'identity', base);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.table).toBe('identity_outbox');
    expect(row.ignore).toBe(true);
    expect(row.values.exchange).toBe(AUDIT_EXCHANGE);
    expect(row.values.event_type).toBe(AUDIT_EVENT);
    expect(row.values.event_id).toBe(id);
    const env = envelopeSchema.parse(JSON.parse(row.values.payload!));
    expect(env.tenant_id).toBe(T);
    expect(env.data).toMatchObject({ source_domain: 'identity', record: { audit_id: id, action: 'team.invite', actor: { id: ACTOR, profile: 'owner' } } });
    expect(JSON.parse(row.values.headers!)).toEqual({ 'x-tenant-id': T });
  });

  it('audit_id é UUIDv5 da chave de idempotência, com namespace por domínio e ação', () => {
    const a = auditIdFor('identity', 'team.invite', 'k-1');
    expect(a).toBe(auditIdFor('identity', 'team.invite', 'k-1'));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5/);
    expect(auditIdFor('tenancy', 'team.invite', 'k-1')).not.toBe(a);
    expect(auditIdFor('identity', 'team.remove', 'k-1')).not.toBe(a);
    expect(auditIdFor('identity', 'team.invite')).not.toBe(auditIdFor('identity', 'team.invite'));
  });

  it('valida o formato audit-record.v1', () => {
    expect(() => toAuditRecord('identity', { ...base, action: 'Team Invite' })).toThrow(AuditRecordInvalid);
    expect(() => toAuditRecord('identity', { ...base, justification: 'x'.repeat(501) })).toThrow(AuditRecordInvalid);
    expect(() => toAuditRecord('identity', { ...base, requestId: 'nao-e-uuid' })).toThrow(AuditRecordInvalid);
  });

  it('recusa nome, e-mail, celular e CPF (REQ-AUD-014)', () => {
    expect(() => toAuditRecord('identity', { ...base, details: { name: 'Ana' } })).toThrow(/dado pessoal/);
    expect(() => toAuditRecord('identity', { ...base, details: { to: 'ana@exemplo.com.br' } })).toThrow(/e-mail/);
    expect(() => toAuditRecord('identity', { ...base, details: { contact: '+55 11 98765-4321' } })).toThrow(/celular/);
    expect(() => toAuditRecord('identity', { ...base, target: { type: 'consumer', id: '111.444.777-35' } })).toThrow(/documento/);
    expect(() => toAuditRecord('identity', { ...base, details: { from_version: 3, to_version: 4, flag: 'platform.example_banner', since: '2026-11-29' } })).not.toThrow();
  });
});
