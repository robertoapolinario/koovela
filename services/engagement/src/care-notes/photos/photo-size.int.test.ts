import { randomBytes } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { actorHeaders, appointment, completedEvent, startEngagementEnv, type EngagementEnv } from '../../__tests__/engagement-env.ts';
import { recordsApp, recordsPorts, teamHeaders } from '../../__tests__/records-env.ts';
import { applySchedulingEvent } from '../../events/scheduling.ts';
import { testCareAlertsKek } from '../alerts/crypto.ts';
import { testCareNotesKek } from '../crypto.ts';
import { MAX_CARE_NOTE_PHOTO_BYTES } from './photos.ts';

// REQ-ANO-011: foto de celular (mais de 1 MiB) entra pela rota e fica ligada à anotação.
let env: EngagementEnv;
let app: FastifyInstance;
const [tenant, business, professional, account] = [newId(), newId(), newId(), newId()];
const clients = new Map<string, { name: string; phone: string; email: null }>();

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const [size, crc] = [Buffer.alloc(4), Buffer.alloc(4)];
  size.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([size, body, crc]);
};

/** PNG de ruído: não comprime, então o tamanho acompanha o número de pixels. */
function noisePng(side: number): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0);
  head.writeUInt32BE(side, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const rows = Array.from({ length: side }, () => Buffer.concat([Buffer.from([0]), randomBytes(side * 3)]));
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}

beforeAll(async () => {
  env = await startEngagementEnv();
  await env.provision(tenant);
  app = await recordsApp(env.openSpaces(), {
    team: { ownProfessionalId: async () => professional },
    careNotesKek: testCareNotesKek,
    careAlertsKek: testCareAlertsKek,
    ports: {
      ...recordsPorts(clients, new Map([[tenant, business]])),
      businessDocument: async (_t, business_id) => ({ business_id, name: 'Studio Sol', person_type: 'company', document_formatted: 'CNPJ **.***.***/0001-**', has_document: true }),
    },
  });
});

afterAll(async () => {
  await app?.close();
  await env?.stop();
});

it('aceita foto acima de 1 MiB, liga à anotação e recusa a que passa de 5 MB', async () => {
  const spaces = env.openSpaces();
  const ap = appointment(tenant, { businessId: business, professionalId: professional, startAt: new Date() });
  clients.set(ap.consumerId, { name: 'Ana Souza', phone: '+5511988885555', email: null });
  await applySchedulingEvent(spaces, completedEvent(ap, new Date()));
  await spaces.global.insertInto('engagement_care_business_tenant').ignore().values({ business_id: uuidToBin(business), tenant_id: uuidToBin(tenant) }).execute();
  const pro = teamHeaders(tenant, { role: 'professional', accountId: account });
  await app.inject({ method: 'PUT', url: '/v1/tenant/care/settings', headers: teamHeaders(tenant, { role: 'owner' }), payload: { business_id: business, notes_enabled: true } });
  await app.inject({ method: 'PUT', url: `/v1/consumer/care-consents/${business}`, headers: actorHeaders('consumer', ap.consumerId), payload: { decision: 'grant', text_version: '1' } });
  const upload = (bytes: Buffer) => app.inject({ method: 'POST', url: `/v1/tenant/appointments/${ap.appointmentId}/care-note-photos`, headers: pro, payload: { content_base64: bytes.toString('base64'), content_type: 'image/png' } });

  const png = noisePng(1000);
  expect(png.length).toBeGreaterThan(2 * 1024 * 1024);
  const photo = await upload(png);
  expect(photo.statusCode, photo.body).toBe(201);

  const note = await app.inject({ method: 'POST', url: `/v1/tenant/appointments/${ap.appointmentId}/care-notes`, headers: pro, payload: { body: 'Tom 7.1', photo_upload_ids: [photo.json().photo_id] } });
  expect(note.statusCode, note.body).toBe(201);
  expect(note.json().photos).toHaveLength(1);

  const big = await upload(Buffer.alloc(MAX_CARE_NOTE_PHOTO_BYTES + 64 * 1024));
  expect(big.statusCode).toBeGreaterThanOrEqual(400);
  expect(big.statusCode).toBeLessThan(500);
});
