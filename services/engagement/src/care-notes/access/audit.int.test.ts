import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { readAuditOutbox } from '@koovela/platform-audit';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, GRANTS_HEADER, ROLES_HEADER, TENANT_HEADER, trustedActor, uuidToBin } from '@koovela/platform-tenancy';
import { startEngagementEnv } from '../../__tests__/engagement-env.ts';
import { deliver } from '../../__tests__/records-env.ts';
import { engagementPlugin } from '../../plugin.ts';
import { sharedSpaces } from '../../tenant-db.ts';
import { testCareAlertsKek } from '../alerts/crypto.ts';
import { clearAttendanceCache } from './access.ts';
import { testCareNotesKek } from '../crypto.ts';

const GW_TOKEN = 'gw-test-token-care-audit-020';
const SECRET_NOTE = 'Evolução sigilosa pós procedimento';
const SECRET_ALERT = 'Alergia grave a lidocaína';

function staffHeaders(tenantId: string, accountId: string, role: string, extra: Record<string, string> = {}) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
    [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: accountId, tenant_id: tenantId, session_id: newId(), auth_time: Math.floor(Date.now() / 1000) }),
    [TENANT_HEADER]: tenantId,
    [ROLES_HEADER]: role,
    ...extra,
  };
}

function supportSessionHeaders(tenantId: string, accountId: string) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
    [ACTOR_HEADER]: encodeActor({ kind: 'support', subject_id: accountId, tenant_id: tenantId, session_id: newId(), auth_time: Math.floor(Date.now() / 1000) }),
    [TENANT_HEADER]: tenantId,
    [ROLES_HEADER]: 'support',
  };
}

describe('US4 auditoria e fim de vínculo (T026; REQ-ANO-032/033/034, SC-003)', () => {
  it('suporte em sessão é negado; fim de vínculo (workforce.engagement.ended.v1) revoga acesso a anotações e alertas; 100% auditado sem conteúdo', async () => {
    clearAttendanceCache();
    const env = await startEngagementEnv();
    const spaces = env.openSpaces();
    const now = new Date('2026-08-10T12:00:00.000Z');
    const tenantId = await env.provision();
    const businessId = newId();
    const branchId = newId();
    const consumerId = newId();
    // A conta que entra no painel e o cadastro na equipe (007) têm ids diferentes.
    const [proAccount, proId] = [newId(), newId()];
    const [strangerAccount, strangerId] = [newId(), newId()];
    const professionals = new Map([[proAccount, proId], [strangerAccount, strangerId]]);
    const appointmentId = newId();

    const app = Fastify({ genReqId: () => newId() });
    await app.register(engagementPlugin, {
      spaces,
      gatewayToken: GW_TOKEN,
      serviceToken: 'svc-test-token',
      careNotesEnabled: () => true,
      careNotesKek: testCareNotesKek,
      careAlertsKek: testCareAlertsKek,
      now: () => now,
      team: { ownProfessionalId: async (_t, headers) => professionals.get(trustedActor(headers, GW_TOKEN)?.subject_id ?? '') ?? null },
      ports: {
        consumer: async () => ({ name: 'Beatriz Lima', pre_registered: false }),
        businesses: async () => [{ business_id: businessId, name: 'Clínica Sol', health_restrictions: true }],
        businessDocument: async () => ({
          business_id: businessId,
          name: 'Clínica Sol',
          person_type: 'company',
          document_formatted: 'CNPJ **.***.***/0001-**',
          has_document: true,
        }),
      },
    });

    try {
      const tdb = spaces.tenant(tenantId);
      await spaces.global.insertInto('engagement_care_business_tenant').values({ business_id: uuidToBin(businessId), tenant_id: uuidToBin(tenantId) }).execute();
      await tdb
        .insertInto('engagement_care_consent')
        .values({
          consent_id: uuidToBin(newId()),
          business_id: uuidToBin(businessId),
          holder_consumer_id: uuidToBin(consumerId),
          state: 'granted',
          text_version: '1',
          channel: 'app',
          challenge_id: null,
          device_fingerprint: 'test',
          ip: '127.0.0.1',
          requested_at: now,
          expires_at: null,
          decided_at: now,
          granted_at: now,
          revoked_at: null,
          created_at: now,
        })
        .execute();
      await tdb
        .insertInto('engagement_appointment_ref')
        .values({
          appointment_id: uuidToBin(appointmentId),
          consumer_id: uuidToBin(consumerId),
          business_id: uuidToBin(businessId),
          branch_id: uuidToBin(branchId),
          item_id: uuidToBin(newId()),
          professional_id: uuidToBin(proId),
          start_at: now,
          timezone: 'America/Sao_Paulo',
          state: 'EM_ATENDIMENTO',
          completed_at: null,
          last_event_at: now,
          origin: 'direct',
        })
        .execute();

      // Profissional cria anotação e alerta
      const nRes = await app.inject({
        method: 'POST',
        url: `/v1/tenant/appointments/${appointmentId}/care-notes`,
        headers: staffHeaders(tenantId, proAccount, 'professional'),
        payload: { body: SECRET_NOTE },
      });
      expect(nRes.statusCode).toBe(201);

      const aRes = await app.inject({
        method: 'POST',
        url: `/v1/tenant/consumers/${consumerId}/care-alerts`,
        headers: staffHeaders(tenantId, proAccount, 'professional'),
        payload: { business_id: businessId, body: SECRET_ALERT },
      });
      expect(aRes.statusCode).toBe(201);

      // Antes do fim do vínculo: profissional lê anotação e alerta
      const beforeNotes = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/care-notes?business_id=${businessId}`,
        headers: staffHeaders(tenantId, proAccount, 'professional'),
      });
      expect(beforeNotes.statusCode).toBe(200);
      expect(beforeNotes.json().items).toHaveLength(1);

      // Quem não atende o cliente não escreve no atendimento nem lê a anotação de outro.
      const foreignWrite = await app.inject({
        method: 'POST',
        url: `/v1/tenant/appointments/${appointmentId}/care-notes`,
        headers: staffHeaders(tenantId, strangerAccount, 'professional'),
        payload: { body: 'x' },
      });
      expect(foreignWrite.statusCode).toBe(403);
      const notesAs = (headers: Record<string, string>) => app.inject({ method: 'GET', url: `/v1/tenant/consumers/${consumerId}/care-notes?business_id=${businessId}`, headers });
      expect((await notesAs(staffHeaders(tenantId, strangerAccount, 'professional'))).json().items).toEqual([]);

      // Gerente: só com a liberação do Proprietário e só na própria filial (REQ-ANO-031)
      const managerNotes = async (extra: Record<string, string>) => {
        const res = await notesAs(staffHeaders(tenantId, newId(), 'manager', extra));
        return res.statusCode === 200 ? res.json().items.length : res.statusCode;
      };
      const granted = { [GRANTS_HEADER]: 'manager.care_note.read' };
      expect(await managerNotes({ [BRANCH_SCOPE_HEADER]: branchId })).not.toBe(1);
      expect(await managerNotes({ ...granted, [BRANCH_SCOPE_HEADER]: branchId })).toBe(1);
      expect(await managerNotes({ ...granted, [BRANCH_SCOPE_HEADER]: newId() })).toBe(0);

      // Suporte em sessão aberta: SEMPRE negado (403)
      const supNotes = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/care-notes?business_id=${businessId}`,
        headers: supportSessionHeaders(tenantId, newId()),
      });
      expect(supNotes.statusCode).toBe(403);

      const supAlerts = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/care-alerts?business_id=${businessId}`,
        headers: supportSessionHeaders(tenantId, newId()),
      });
      expect(supAlerts.statusCode).toBe(403);

      // Fim do vínculo via evento real workforce.engagement.ended.v1
      const ended = createEnvelope({
        event_type: 'workforce.engagement.ended.v1',
        tenant_id: tenantId,
        actor: { type: 'user', id: newId() },
        correlation_id: newId(),
        data: { professional_id: proId },
      });
      await deliver(ended);

      // Após fim do vínculo: profissional perde acesso à anotação e ao conteúdo do alerta
      const afterNotes = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/care-notes?business_id=${businessId}`,
        headers: staffHeaders(tenantId, proAccount, 'professional'),
      });
      expect(afterNotes.statusCode).toBe(200);
      expect(afterNotes.json().items).toHaveLength(0);

      const afterAlerts = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/care-alerts?business_id=${businessId}`,
        headers: staffHeaders(tenantId, proAccount, 'professional'),
      });
      expect(afterAlerts.statusCode).toBe(200);
      expect(afterAlerts.json().items).toEqual([]);
      expect(afterAlerts.body).not.toContain(SECRET_ALERT);

      // 100% auditado sem conteúdo sensível
      const audits = await readAuditOutbox(tdb as never, 'engagement');
      expect(audits.length).toBeGreaterThanOrEqual(5);
      const serialized = JSON.stringify(audits);
      expect(serialized).not.toContain(SECRET_NOTE);
      expect(serialized).not.toContain(SECRET_ALERT);
    } finally {
      await app.close();
      await sharedSpaces().destroy();
      await env.stop();
    }
  }, 180_000);
});
