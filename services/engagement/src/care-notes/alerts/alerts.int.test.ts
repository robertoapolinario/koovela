import Fastify from 'fastify';
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { readAuditOutbox } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER, trustedActor, uuidToBin } from '@koovela/platform-tenancy';
import { startEngagementEnv } from '../../__tests__/engagement-env.ts';
import { engagementPlugin } from '../../plugin.ts';
import { testCareAlertsKek } from './crypto.ts';

const GW_TOKEN = 'gw-test-token-care-alerts-020';
const SECRET_ALERT = 'Alergia severa a amônia e látex';

function staffHeaders(tenantId: string, accountId: string, role: string) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
    [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: accountId, tenant_id: tenantId, session_id: newId(), auth_time: Math.floor(Date.now() / 1000) }),
    [TENANT_HEADER]: tenantId,
    [ROLES_HEADER]: role,
  };
}

function consumerHeaders(consumerId: string) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
    [ACTOR_HEADER]: encodeActor({ kind: 'consumer', subject_id: consumerId, session_id: newId(), auth_time: Math.floor(Date.now() / 1000) }),
    [ROLES_HEADER]: 'consumer',
  };
}

describe('care-alerts US3 integração (T022; REQ-ANO-021/022/052)', () => {
  it('cifrado no banco, visível a quem atende, só has_active_alert para recepção/gerente, bloqueio sem consentimento e 404 cross-tenant', async () => {
    const env = await startEngagementEnv();
    const spaces = env.openSpaces();
    const now = new Date('2026-08-10T12:00:00.000Z');
    const tenantA = await env.provision();
    const tenantB = await env.provision();
    const bizA = newId();
    const bizB = newId();
    const branchA = newId();
    const consumerId = newId();
    const proA = newId();
    const proB = newId();
    const proNoAppt = newId();
    const ownerA = newId();
    const ownerB = newId();

    const app = Fastify({ genReqId: () => newId() });
    await app.register(engagementPlugin, {
      spaces,
      gatewayToken: GW_TOKEN,
      serviceToken: 'svc-test-token',
      careNotesEnabled: () => true,
      careAlertsKek: testCareAlertsKek,
      now: () => now,
      team: { ownProfessionalId: async (_t, headers) => trustedActor(headers, GW_TOKEN)?.subject_id ?? null },
      ports: {
        consumer: async () => ({ name: 'Carlos Eduardo', pre_registered: false }),
        businesses: async (tid) =>
          tid === tenantA
            ? [{ business_id: bizA, name: 'Clínica A', health_restrictions: true }]
            : [{ business_id: bizB, name: 'Clínica B', health_restrictions: true }],
        businessDocument: async (tid, bid) => ({
          business_id: bid,
          name: tid === tenantA ? 'Clínica A' : 'Clínica B',
          person_type: 'company',
          document_formatted: 'CNPJ **.***.***/0001-**',
          has_document: true,
        }),
      },
    });

    try {
      const schemaA = `t_${tenantA.replace(/-/g, '')}`;
      const tdbA = spaces.tenant(tenantA);

      // 1) Sem consentimento vigente -> 403 e nada escrito
      const noConsent = await app.inject({
        method: 'POST',
        url: `/v1/tenant/consumers/${consumerId}/care-alerts`,
        headers: staffHeaders(tenantA, proA, 'professional'),
        payload: { business_id: bizA, body: SECRET_ALERT },
      });
      expect(noConsent.statusCode).toBe(403);
      expect(noConsent.json().code).toBe('care.consent_required');
      expect(await tdbA.selectFrom('engagement_care_alert').selectAll().execute()).toHaveLength(0);

      // Concede consentimento
      await spaces.global
        .insertInto('engagement_care_business_tenant')
        .values({ business_id: uuidToBin(bizA), tenant_id: uuidToBin(tenantA) })
        .execute();
      const consentRes = await app.inject({
        method: 'PUT',
        url: `/v1/consumer/care-consents/${bizA}`,
        headers: consumerHeaders(consumerId),
        payload: { decision: 'grant', text_version: '1', channel: 'app' },
      });
      expect(consentRes.statusCode).toBe(200);

      // Agenda futura confirmada para proB (vai atender o cliente)
      await tdbA
        .insertInto('engagement_appointment_ref')
        .values({
          appointment_id: uuidToBin(newId()),
          consumer_id: uuidToBin(consumerId),
          business_id: uuidToBin(bizA),
          branch_id: uuidToBin(branchA),
          item_id: uuidToBin(newId()),
          professional_id: uuidToBin(proB),
          start_at: new Date(now.getTime() + 86_400_000),
          timezone: 'America/Sao_Paulo',
          state: 'CONFIRMADO',
          completed_at: null,
          last_event_at: now,
          origin: 'direct',
        })
        .execute();

      // 2) proA cria alerta
      const createRes = await app.inject({
        method: 'POST',
        url: `/v1/tenant/consumers/${consumerId}/care-alerts`,
        headers: staffHeaders(tenantA, proA, 'professional'),
        payload: { business_id: bizA, body: SECRET_ALERT },
      });
      expect(createRes.statusCode).toBe(201);
      expect(createRes.headers['cache-control']).toBe('no-store');
      const alertId = createRes.json().alert_id as string;

      // 3) Prova: texto cifrado no banco, nunca em claro em outbox/log/auditoria
      const rawRow = await sql<{ body: string }>`SELECT body FROM ${sql.id(schemaA)}.engagement_care_alert`.execute(env.root);
      expect(rawRow.rows[0]!.body).not.toContain(SECRET_ALERT);
      expect(rawRow.rows[0]!.body).toMatch(/^kv1\./);

      const outbox = await sql<{ payload: unknown }>`
        SELECT payload FROM ${sql.id(schemaA)}.engagement_outbox
        WHERE event_type = 'engagement.care_alert.changed.v1'
      `.execute(env.root);
      expect(JSON.stringify(outbox.rows)).not.toContain(SECRET_ALERT);

      // 4) proB (com agendamento futuro) vê o conteúdo
      const proBRes = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/care-alerts?business_id=${bizA}`,
        headers: staffHeaders(tenantA, proB, 'professional'),
      });
      expect(proBRes.statusCode).toBe(200);
      expect(proBRes.json().has_active_alert).toBe(true);
      expect(proBRes.json().items[0].body).toBe(SECRET_ALERT);

      // 5) proNoAppt (sem agendamento) não vê o texto
      const proNoneRes = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/care-alerts?business_id=${bizA}`,
        headers: staffHeaders(tenantA, proNoAppt, 'professional'),
      });
      expect(proNoneRes.statusCode).toBe(200);
      expect(proNoneRes.json().has_active_alert).toBe(true);
      expect(proNoneRes.json().items).toEqual([]);

      // 6) Recepção vê apenas has_active_alert = true, nunca o texto
      const recRes = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/care-alerts?business_id=${bizA}`,
        headers: staffHeaders(tenantA, newId(), 'receptionist'),
      });
      expect(recRes.statusCode).toBe(200);
      expect(recRes.json()).toEqual({ has_active_alert: true, items: [] });
      expect(recRes.body).not.toContain(SECRET_ALERT);

      // 7) Gerente sem liberação vê apenas has_active_alert
      const mgrRes = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/care-alerts?business_id=${bizA}`,
        headers: staffHeaders(tenantA, newId(), 'manager'),
      });
      expect(mgrRes.statusCode).toBe(200);
      expect(mgrRes.json()).toEqual({ has_active_alert: true, items: [] });

      // 8) Outro negócio (tenantB) -> 404 na desativação e vazio na consulta
      const otherDel = await app.inject({
        method: 'DELETE',
        url: `/v1/tenant/care-alerts/${alertId}`,
        headers: staffHeaders(tenantB, ownerB, 'owner'),
      });
      expect(otherDel.statusCode).toBe(404);

      const otherList = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/care-alerts`,
        headers: staffHeaders(tenantB, ownerB, 'owner'),
      });
      expect(otherList.statusCode).toBe(200);
      expect(otherList.json()).toEqual({ has_active_alert: false, items: [] });

      // 9) Proprietário desativa e histórico é preservado
      const delRes = await app.inject({
        method: 'DELETE',
        url: `/v1/tenant/care-alerts/${alertId}`,
        headers: staffHeaders(tenantA, ownerA, 'owner'),
      });
      expect(delRes.statusCode).toBe(200);
      expect(delRes.json().state).toBe('deactivated');
      expect(delRes.json().deactivated_by).toBe(ownerA);

      const afterDel = await tdbA
        .selectFrom('engagement_care_alert')
        .select(['state', 'deactivated_by', 'deactivated_at'])
        .where('alert_id', '=', uuidToBin(alertId))
        .executeTakeFirstOrThrow();
      expect(afterDel.state).toBe('deactivated');
      expect(afterDel.deactivated_at).not.toBeNull();

      // 10) Auditoria gravada sem texto do alerta
      const audits = await readAuditOutbox(tdbA as never, 'engagement');
      expect(JSON.stringify(audits)).not.toContain(SECRET_ALERT);
    } finally {
      await app.close();
      await env.stop();
    }
  }, 180_000);
});
