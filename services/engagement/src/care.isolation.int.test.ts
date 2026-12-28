import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { assertIsolation, isolationCases, isolationTenants, runIsolationMatrix } from '@koovela/testing-isolation';
import { actorHeaders, appointment, completedEvent, GW_TOKEN, startEngagementEnv, type EngagementEnv } from './__tests__/engagement-env.ts';
import { recordsApp, recordsPorts, teamHeaders } from './__tests__/records-env.ts';
import { testCareAlertsKek } from './care-notes/alerts/crypto.ts';
import { testCareNotesKek } from './care-notes/crypto.ts';
import { applySchedulingEvent } from './events/scheduling.ts';
import { registerCareIsolationCases } from './isolation.cases.ts';

// T041: anotações, alertas, ficha e base na suíte de isolamento (`pnpm test:isolation`; CONST II).
let env: EngagementEnv;
let app: FastifyInstance;
const [account, professional] = [newId(), newId()];
const businessOf = new Map<string, string>();
const clients = new Map<string, { name: string; phone: string; email: null }>();

beforeAll(async () => {
  env = await startEngagementEnv();
  const { a, b } = isolationTenants();
  for (const t of [a, b]) {
    await env.provision(t.tenant_id);
    businessOf.set(t.tenant_id, newId());
  }
  const spaces = env.openSpaces();
  app = await recordsApp(spaces, {
    team: { ownProfessionalId: async () => professional },
    careNotesKek: testCareNotesKek,
    careAlertsKek: testCareAlertsKek,
    ports: {
      ...recordsPorts(clients, businessOf),
      businessDocument: async (_t, business_id) => ({ business_id, name: 'Studio Sol', person_type: 'company', document_formatted: 'CNPJ **.***.***/0001-**', has_document: true }),
    },
  });

  const ok = async (res: Promise<{ statusCode: number; body: string; json(): unknown }>, status: number) => {
    const r = await res;
    expect(r.statusCode, r.body).toBe(status);
    return r.json() as Record<string, string>;
  };
  registerCareIsolationCases({
    app,
    gatewayToken: GW_TOKEN,
    professionalAccount: account,
    seed: async (tenantId) => {
      const businessId = businessOf.get(tenantId) as string;
      const ap = appointment(tenantId, { businessId, professionalId: professional, startAt: new Date() });
      clients.set(ap.consumerId, { name: 'Ana Souza', phone: '+5511988885555', email: null });
      const open = appointment(tenantId, { businessId, professionalId: professional, consumerId: ap.consumerId, startAt: new Date() });
      for (const a of [ap, open]) await applySchedulingEvent(spaces, completedEvent(a, new Date()));
      await spaces.global.insertInto('engagement_care_business_tenant').ignore().values({ business_id: uuidToBin(businessId), tenant_id: uuidToBin(tenantId) }).execute();
      const pro = teamHeaders(tenantId, { role: 'professional', accountId: account });
      await ok(app.inject({ method: 'PUT', url: '/v1/tenant/care/settings', headers: teamHeaders(tenantId, { role: 'owner' }), payload: { business_id: businessId, notes_enabled: true } }), 200);
      await ok(app.inject({ method: 'PUT', url: `/v1/consumer/care-consents/${businessId}`, headers: actorHeaders('consumer', ap.consumerId), payload: { decision: 'grant', text_version: '1' } }), 200);
      const note = await ok(app.inject({ method: 'POST', url: `/v1/tenant/appointments/${ap.appointmentId}/care-notes`, headers: pro, payload: { body: 'Tom 7.1' } }), 201);
      // Repetir o envio não cria a segunda nem quebra.
      const again = await ok(app.inject({ method: 'POST', url: `/v1/tenant/appointments/${ap.appointmentId}/care-notes`, headers: pro, payload: { body: 'Tom 7.1' } }), 409);
      expect(again.code).toBe('care.note_exists');
      const alert = await ok(app.inject({ method: 'POST', url: `/v1/tenant/consumers/${ap.consumerId}/care-alerts`, headers: pro, payload: { business_id: businessId, body: 'Alergia' } }), 201);
      return { openAppointmentId: open.appointmentId, consumerId: ap.consumerId, noteId: note.note_id as string, alertId: alert.alert_id as string };
    },
  });
});

afterAll(async () => {
  await app?.close();
  await env?.stop();
});

it('anotação, alerta, ficha e preferências de B respondem 404 para a equipe de A; o controle B→B encontra', async () => {
  const cases = isolationCases().filter((c) => c.domain === 'engagement');
  expect(cases).toHaveLength(6);
  assertIsolation(await runIsolationMatrix(cases));
});
