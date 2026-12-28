import Fastify from 'fastify';
import { sql, type Kysely } from 'kysely';
import { describe, expect, it } from 'vitest';
import { readAuditOutbox } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER, trustedActor, uuidToBin } from '@koovela/platform-tenancy';
import { startEngagementEnv } from '../../__tests__/engagement-env.ts';
import type { EngagementTenantDb } from '../../db.ts';
import { engagementPlugin } from '../../plugin.ts';
import { clearAttendanceCache } from '../access/access.ts';
import { testCareNotesKek } from '../crypto.ts';

/** 1x1 JPEG válido em base64 + inserção de segmento APP1 (EXIF) contendo marcador secreto. */
const TINY_JPEG_B64 =
  '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAEAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJAB58//2Q==';

function makeJpegWithExif(marker: string): Buffer {
  const base = Buffer.from(TINY_JPEG_B64, 'base64');
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), Buffer.from(marker, 'ascii')]);
  const app1 = Buffer.alloc(4 + payload.length);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1.writeUInt16BE(2 + payload.length, 2);
  payload.copy(app1, 4);
  return Buffer.concat([base.subarray(0, 2), app1, base.subarray(2)]);
}

const GW_TOKEN = 'gw-test-token-care-notes-020';
const SECRET_BODY = 'Paciente relatou sensibilidade no couro cabeludo após tintura 7.1';
const SECRET_EDIT = 'Paciente relatou leve sensibilidade; aplicado tônico calmante';
const SECRET_ADDENDUM = 'Retorno em 15 dias sem desconforto';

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

async function seedAppointment(
  tdb: Kysely<EngagementTenantDb>,
  input: {
    appointmentId: string;
    consumerId: string;
    businessId: string;
    branchId: string;
    professionalId: string;
    state: string;
    startAt: Date;
    completedAt: Date | null;
  },
) {
  await tdb
    .insertInto('engagement_appointment_ref')
    .values({
      appointment_id: uuidToBin(input.appointmentId),
      consumer_id: uuidToBin(input.consumerId),
      business_id: uuidToBin(input.businessId),
      branch_id: uuidToBin(input.branchId),
      item_id: uuidToBin(newId()),
      professional_id: uuidToBin(input.professionalId),
      start_at: input.startAt,
      timezone: 'America/Sao_Paulo',
      state: input.state,
      completed_at: input.completedAt,
      last_event_at: input.completedAt ?? input.startAt,
      origin: 'direct',
    })
    .execute();
}

describe('care-notes US2 integração (T016; REQ-ANO-011..014, REQ-ANO-032/052)', () => {
  it('cifra por registro, versões em 24h, adendo, EXIF removido, bloqueio sem consentimento, janela 7d e isolamento 404', async () => {
    clearAttendanceCache();
    const env = await startEngagementEnv();
    const spaces = env.openSpaces();
    let clock = new Date('2026-08-10T12:00:00.000Z');
    const tenantA = await env.provision();
    const tenantB = await env.provision();
    const bizA = newId();
    const bizB = newId();
    const branchA = newId();
    const consumerId = newId();
    const proId = newId();
    const ownerId = newId();

    const app = Fastify({ genReqId: () => newId() });
    await app.register(engagementPlugin, {
      spaces,
      gatewayToken: GW_TOKEN,
      serviceToken: 'svc-test-token',
      careNotesEnabled: () => true,
      careNotesKek: testCareNotesKek,
      now: () => clock,
      team: { ownProfessionalId: async (_t, headers) => trustedActor(headers, GW_TOKEN)?.subject_id ?? null },
      ports: {
        consumer: async () => ({ name: 'Ana Paula', pre_registered: false }),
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

      // 1) Agendamento em atendimento sem consentimento -> bloqueado (nada escrito)
      const apptActive = newId();
      await seedAppointment(tdbA, {
        appointmentId: apptActive,
        consumerId,
        businessId: bizA,
        branchId: branchA,
        professionalId: proId,
        state: 'EM_ATENDIMENTO',
        startAt: clock,
        completedAt: null,
      });

      const noConsent = await app.inject({
        method: 'POST',
        url: `/v1/tenant/appointments/${apptActive}/care-notes`,
        headers: staffHeaders(tenantA, proId, 'professional'),
        payload: { body: SECRET_BODY },
      });
      expect(noConsent.statusCode).toBe(403);
      expect(noConsent.json().code).toBe('care.consent_required');

      const countAfterDenied = await tdbA.selectFrom('engagement_care_note').selectAll().execute();
      expect(countAfterDenied).toHaveLength(0);

      // Registra negócio no índice e concede consentimento como consumidor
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

      // 2) Cancelado / falta -> care.appointment_not_eligible
      const apptCancelled = newId();
      await seedAppointment(tdbA, {
        appointmentId: apptCancelled,
        consumerId,
        businessId: bizA,
        branchId: branchA,
        professionalId: proId,
        state: 'CANCELADO',
        startAt: clock,
        completedAt: null,
      });
      const cancelledRes = await app.inject({
        method: 'POST',
        url: `/v1/tenant/appointments/${apptCancelled}/care-notes`,
        headers: staffHeaders(tenantA, proId, 'professional'),
        payload: { body: SECRET_BODY },
      });
      expect(cancelledRes.statusCode).toBe(409);
      expect(cancelledRes.json().code).toBe('care.appointment_not_eligible');

      // 3) 8 dias após conclusão -> care.window_closed
      const apptOld = newId();
      await seedAppointment(tdbA, {
        appointmentId: apptOld,
        consumerId,
        businessId: bizA,
        branchId: branchA,
        professionalId: proId,
        state: 'CONCLUIDO',
        startAt: new Date(clock.getTime() - 9 * 86_400_000),
        completedAt: new Date(clock.getTime() - 8 * 86_400_000),
      });
      const oldRes = await app.inject({
        method: 'POST',
        url: `/v1/tenant/appointments/${apptOld}/care-notes`,
        headers: staffHeaders(tenantA, proId, 'professional'),
        payload: { body: SECRET_BODY },
      });
      expect(oldRes.statusCode).toBe(409);
      expect(oldRes.json().code).toBe('care.window_closed');

      // 4) Upload de foto com metadados EXIF -> EXIF removido e bytes cifrados no banco
      const rawJpegWithExif = makeJpegWithExif('EXIF_SECRET_ARTIST_GPS_CAM');

      const photoRes = await app.inject({
        method: 'POST',
        url: `/v1/tenant/appointments/${apptActive}/care-note-photos`,
        headers: staffHeaders(tenantA, proId, 'professional'),
        payload: { content_base64: rawJpegWithExif.toString('base64'), content_type: 'image/jpeg' },
      });
      expect(photoRes.statusCode, photoRes.body).toBe(201);
      const photoId = photoRes.json().photo_id as string;

      // 5) Criar anotação com modelo + foto
      const createRes = await app.inject({
        method: 'POST',
        url: `/v1/tenant/appointments/${apptActive}/care-notes`,
        headers: staffHeaders(tenantA, proId, 'professional'),
        payload: { body: SECRET_BODY, template_id: 'tpl-health-v1', photo_upload_ids: [photoId] },
      });
      expect(createRes.statusCode).toBe(201);
      const created = createRes.json();
      expect(created.body).toBe(SECRET_BODY);
      expect(created.version_count).toBe(1);
      expect(created.photos).toHaveLength(1);
      expect(createRes.headers['cache-control']).toBe('no-store');

      // 6) Prova: nada em claro no banco nem no outbox (texto, EXIF)
      const rawNote = await sql<{ body: string }>`SELECT body FROM ${sql.id(schemaA)}.engagement_care_note`.execute(env.root);
      expect(rawNote.rows[0]!.body).not.toContain(SECRET_BODY);
      expect(rawNote.rows[0]!.body).toMatch(/^kv1\./);

      const rawPhoto = await sql<{ cipher_bytes: Buffer }>`SELECT cipher_bytes FROM ${sql.id(schemaA)}.engagement_care_note_photo`.execute(env.root);
      expect(rawPhoto.rows[0]!.cipher_bytes.toString('utf8')).not.toContain('EXIF_SECRET_ARTIST');

      const outboxRows = await sql<{ payload: unknown }>`
        SELECT payload FROM ${sql.id(schemaA)}.engagement_outbox
        WHERE event_type = 'engagement.care_note.changed.v1'
      `.execute(env.root);
      expect(JSON.stringify(outboxRows.rows)).not.toContain(SECRET_BODY);

      // 7) Editar dentro de 24h cria versão 2
      clock = new Date(clock.getTime() + 2 * 3600_000);
      const editRes = await app.inject({
        method: 'PATCH',
        url: `/v1/tenant/care-notes/${created.note_id}`,
        headers: staffHeaders(tenantA, proId, 'professional'),
        payload: { body: SECRET_EDIT },
      });
      expect(editRes.statusCode).toBe(200);
      expect(editRes.json().version_count).toBe(2);
      expect(editRes.json().body).toBe(SECRET_EDIT);

      // 8) Após 24h, edição retorna care.note_closed e adendo é aceito
      clock = new Date(clock.getTime() + 25 * 3600_000);
      const closedEditRes = await app.inject({
        method: 'PATCH',
        url: `/v1/tenant/care-notes/${created.note_id}`,
        headers: staffHeaders(tenantA, proId, 'professional'),
        payload: { body: 'tentativa após 24h' },
      });
      expect(closedEditRes.statusCode).toBe(409);
      expect(closedEditRes.json().code).toBe('care.note_closed');

      const addendumRes = await app.inject({
        method: 'POST',
        url: `/v1/tenant/care-notes/${created.note_id}/addenda`,
        headers: staffHeaders(tenantA, proId, 'professional'),
        payload: { body: SECRET_ADDENDUM },
      });
      expect(addendumRes.statusCode).toBe(201);
      expect(addendumRes.json().body).toBe(SECRET_ADDENDUM);

      // 9) Consumidor lê as próprias anotações (com adendo)
      const myNotesRes = await app.inject({
        method: 'GET',
        url: `/v1/consumer/care-notes?business_id=${bizA}`,
        headers: consumerHeaders(consumerId),
      });
      expect(myNotesRes.statusCode).toBe(200);
      expect(myNotesRes.json().items).toHaveLength(1);
      expect(myNotesRes.json().items[0].addenda[0].body).toBe(SECRET_ADDENDUM);

      // 10) Outro negócio (tenantB) não enxerga a anotação -> 404
      const otherEdit = await app.inject({
        method: 'PATCH',
        url: `/v1/tenant/care-notes/${created.note_id}`,
        headers: staffHeaders(tenantB, ownerId, 'owner'),
        payload: { body: 'tentativa outro negócio' },
      });
      expect(otherEdit.statusCode).toBe(404);

      const otherList = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/care-notes`,
        headers: staffHeaders(tenantB, ownerId, 'owner'),
      });
      expect(otherList.statusCode).toBe(200);
      expect(otherList.json().items).toHaveLength(0);

      // 11) Recepção é negada (403)
      const recRes = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers/${consumerId}/care-notes`,
        headers: staffHeaders(tenantA, newId(), 'receptionist'),
      });
      expect(recRes.statusCode).toBe(403);

      // 12) Auditoria gravada sem conteúdo
      const auditRows = await readAuditOutbox(tdbA as never, 'engagement');
      const relevant = auditRows.filter((r) => {
        const rec = r as unknown as { action?: string; entry?: { action?: string } };
        const action = rec.action ?? rec.entry?.action ?? '';
        return ['care_note.read', 'consumer.care_note.read', 'care_note.write'].includes(action);
      });
      expect(relevant.length).toBeGreaterThanOrEqual(4);
      const auditText = JSON.stringify(relevant);
      expect(auditText).not.toContain(SECRET_BODY);
      expect(auditText).not.toContain(SECRET_EDIT);
      expect(auditText).not.toContain(SECRET_ADDENDUM);
    } finally {
      await app.close();
      await env.stop();
    }
  }, 180_000);
});
