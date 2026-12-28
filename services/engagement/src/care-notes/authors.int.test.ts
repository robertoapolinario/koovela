import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { actorHeaders, appointment, completedEvent, startEngagementEnv, type EngagementEnv } from '../__tests__/engagement-env.ts';
import { recordsApp, recordsPorts, teamHeaders } from '../__tests__/records-env.ts';
import { httpPorts } from '../clients/ports.ts';
import { applySchedulingEvent } from '../events/scheduling.ts';
import { testCareAlertsKek } from './alerts/crypto.ts';
import { testCareNotesKek } from './crypto.ts';

// US3.2 e US4.4: anotação e alerta chegam com autor e data, pelas rotas; sem os nomes, continuam chegando.
let env: EngagementEnv;
let app: FastifyInstance;
let down = false;
const asked: string[] = [];
const [tenant, business, professional, account] = [newId(), newId(), newId(), newId()];
const clients = new Map<string, { name: string; phone: string; email: null }>();

beforeAll(async () => {
  env = await startEngagementEnv();
  await env.provision(tenant);
  const identity = httpPorts({
    baseUrl: 'http://core',
    tokens: { identity: 'svc' },
    fetch: (async (url: string, init: RequestInit) => {
      if (down) return new Response('{}', { status: 503 });
      asked.push(`${url} ${String(init.body)}`);
      return Response.json({ items: [{ account_id: account, display_name: 'Bia Lopes' }] });
    }) as unknown as typeof fetch,
  });
  app = await recordsApp(env.openSpaces(), {
    team: { ownProfessionalId: async () => professional },
    names: {
      professionalName: async () => {
        if (down) throw new Error('workforce respondeu 503');
        return 'Bia Lopes';
      },
    },
    careNotesKek: testCareNotesKek,
    careAlertsKek: testCareAlertsKek,
    ports: {
      ...recordsPorts(clients, new Map([[tenant, business]])),
      staffNames: identity.staffNames!,
      businessDocument: async (_t, business_id) => ({ business_id, name: 'Studio Sol', person_type: 'company', document_formatted: 'CNPJ **.***.***/0001-**', has_document: true }),
    },
  });
});
afterAll(async () => {
  await app?.close();
  await env?.stop();
});

it('devolve o autor da anotação, do adendo e do alerta; a queda dos nomes não esconde o conteúdo', async () => {
  const spaces = env.openSpaces();
  const ap = appointment(tenant, { businessId: business, professionalId: professional, startAt: new Date() });
  clients.set(ap.consumerId, { name: 'Ana Souza', phone: '+5511988885555', email: null });
  await applySchedulingEvent(spaces, completedEvent(ap, new Date()));
  await spaces.global.insertInto('engagement_care_business_tenant').ignore().values({ business_id: uuidToBin(business), tenant_id: uuidToBin(tenant) }).execute();
  const pro = teamHeaders(tenant, { role: 'professional', accountId: account });
  const owner = teamHeaders(tenant, { role: 'owner' });
  await app.inject({ method: 'PUT', url: '/v1/tenant/care/settings', headers: owner, payload: { business_id: business, notes_enabled: true } });
  await app.inject({ method: 'PUT', url: `/v1/consumer/care-consents/${business}`, headers: actorHeaders('consumer', ap.consumerId), payload: { decision: 'grant', text_version: '1' } });
  const note = await app.inject({ method: 'POST', url: `/v1/tenant/appointments/${ap.appointmentId}/care-notes`, headers: pro, payload: { body: 'Tom 7.1' } });
  expect(note.statusCode, note.body).toBe(201);
  const addendum = await app.inject({ method: 'POST', url: `/v1/tenant/care-notes/${note.json().note_id}/addenda`, headers: pro, payload: { body: 'Usada máscara.' } });
  expect(addendum.statusCode, addendum.body).toBe(201);
  const alert = await app.inject({ method: 'POST', url: `/v1/tenant/consumers/${ap.consumerId}/care-alerts`, headers: pro, payload: { business_id: business, body: 'Alergia a amônia' } });
  expect(alert.statusCode, alert.body).toBe(201);

  const read = async (url: string, headers: Record<string, string>) => {
    const r = await app.inject({ method: 'GET', url, headers });
    expect(r.statusCode, r.body).toBe(200);
    return r.json().items[0] as Record<string, unknown>;
  };
  const notesUrl = `/v1/tenant/consumers/${ap.consumerId}/care-notes?business_id=${business}`;
  const alertsUrl = `/v1/tenant/consumers/${ap.consumerId}/care-alerts?business_id=${business}`;
  const mine = `/v1/consumer/care-notes?business_id=${business}`;
  const consumer = actorHeaders('consumer', ap.consumerId);

  expect(await read(notesUrl, pro)).toMatchObject({ author_name: 'Bia Lopes', is_author: true, item_id: expect.any(String), addenda: [{ author_name: 'Bia Lopes' }] });
  expect(await read(notesUrl, owner)).toMatchObject({ author_name: 'Bia Lopes', is_author: false });
  const own = await read(mine, consumer);
  expect(own).toMatchObject({ author_name: 'Bia Lopes', saved_at: expect.any(String), addenda: [{ author_name: 'Bia Lopes' }] });
  expect(own).not.toHaveProperty('is_author');
  expect(await read(alertsUrl, pro)).toMatchObject({ author_name: 'Bia Lopes', body: 'Alergia a amônia' });
  expect(asked).toEqual([`http://core/v1/internal/identity/staff/names ${JSON.stringify({ tenant_id: tenant, account_ids: [account] })}`]);

  down = true;
  expect(await read(alertsUrl, pro)).toMatchObject({ author_name: null, body: 'Alergia a amônia' });
  expect(await read(mine, consumer)).toMatchObject({ author_name: null, body: 'Tom 7.1' });
});
