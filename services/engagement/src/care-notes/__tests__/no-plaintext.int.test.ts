import { describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { newId } from '@koovela/platform-outbox';
import { startEngagementEnv } from '../../__tests__/engagement-env.ts';
import { CareConsentService } from '../consent/consent.ts';

/**
 * Remove UUIDs do texto serializado antes de procurar CPF sem pontuação: os 12 últimos caracteres
 * hexadecimais de um UUIDv7 podem conter 11–12 dígitos 0–9 consecutivos e gerar falso positivo.
 */
function stripUuids(text: string): string {
  return text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '');
}

/**
 * T004 (spec 020, REQ-ANO-012/052, D73, SC-004):
 * - Nenhuma tabela `engagement_care_*` tem índice FULLTEXT.
 * - Eventos, logs e texto de consentimento nunca vazam CPF completo nem token do link único.
 */
describe('segurança e não-vazamento em care-notes (T004)', () => {
  it('tabelas engagement_care_* não têm índice FULLTEXT, e eventos/consentimento não vazam CPF completo nem token', async () => {
    const env = await startEngagementEnv();
    try {
      const spaces = env.openSpaces();
      const tenantId = await env.provision();
      const schema = `t_${tenantId.replace(/-/g, '')}`;

      const fulltext = await sql<{ table_name: string; index_name: string }>`
        SELECT TABLE_NAME AS table_name, INDEX_NAME AS index_name
        FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = ${schema}
          AND TABLE_NAME LIKE 'engagement\\_care\\_%'
          AND INDEX_TYPE = 'FULLTEXT'
      `.execute(env.root);
      expect(fulltext.rows).toEqual([]);

      const businessId = newId();
      const consumerId = newId();
      const events: unknown[] = [];
      const svc = new CareConsentService({
        spaces,
        enabled: async () => () => true,
        ports: () => ({
          consumer: async () => ({ name: 'Maria Clara', pre_registered: false }),
          businesses: async () => [{ business_id: businessId, name: 'Clínica Luz', health_restrictions: true }],
          businessDocument: async () => ({
            business_id: businessId,
            name: 'Clínica Luz',
            person_type: 'individual',
            document_formatted: 'CPF ***.456.789-**',
            has_document: true,
          }),
          careOtpIssue: async () => ({ challenge_id: newId(), phone_masked: '+55 11 9****-4321', expires_at: new Date().toISOString() }),
          careOtpVerify: async () => ({ verified: true }),
        }),
      });

      const req = await svc.requestConsent(
        { tenantId, accountId: newId(), roles: ['owner'], branchScope: null },
        { consumerId, businessId, channel: 'notice_link' },
        { ip: '10.0.0.1', requestId: newId(), correlationId: newId() },
      );
      const issued = await svc.issueSingleUseLink(tenantId, req.request_id);
      expect(issued).not.toBeNull();

      const outbox = await sql<{ payload: unknown }>`
        SELECT payload FROM ${sql.id(schema)}.engagement_outbox
        WHERE event_type LIKE 'engagement.care_consent.%'
      `.execute(env.root);
      for (const r of outbox.rows) events.push(r.payload);
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain(issued!.token);
      expect(stripUuids(serialized)).not.toMatch(/\d{3}\.?\d{3}\.?\d{3}-?\d{2}/);

      const linkView = await svc.openLink(issued!.token);
      expect(linkView).not.toBeNull();
      expect(linkView!.consent_text).toContain('CPF ***.456.789-**');
      expect(linkView!.consent_text).not.toMatch(/\d{3}\.\d{3}\.\d{3}-\d{2}/);
    } finally {
      await env.stop();
    }
  }, 180_000);

  it('stripUuids evita falso positivo em UUIDv7 sem mascarar CPF real (com ou sem pontuação)', () => {
    const cpfRegex = /\d{3}\.?\d{3}\.?\d{3}-?\d{2}/;
    const onlyUuids = JSON.stringify({
      request_id: '01a2ba71-20fc-7469-b57e-041540399618',
      consumer_id: '01a2ba73-f99d-72bd-b418-16158210859a',
    });
    expect(stripUuids(onlyUuids)).not.toMatch(cpfRegex);

    const withFormattedCpf = JSON.stringify({
      request_id: '01a2ba71-20fc-7469-b57e-041540399618',
      document: '123.456.789-01',
    });
    expect(stripUuids(withFormattedCpf)).toMatch(cpfRegex);

    const withUnformattedCpf = JSON.stringify({
      request_id: '01a2ba73-f99d-72bd-b418-16158210859a',
      document: '12345678901',
    });
    expect(stripUuids(withUnformattedCpf)).toMatch(cpfRegex);
  });
});
