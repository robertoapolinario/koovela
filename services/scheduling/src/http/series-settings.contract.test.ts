import { GetSeriesSettingsResponse, UpdateSeriesSettingsBody, UpdateSeriesSettingsResponse } from '@koovela/sdk/zod/series';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER } from '@koovela/platform-tenancy';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { SeriesSettingsInput, SeriesSettingsView } from '../series/settings.ts';
import { problemHandler } from './problem.ts';
import { registerSeriesRoutes } from './series.ts';

const GW = 'gw-secret';
const TENANT = '01900000-0000-7000-8000-000000000001';
const BUSINESS = '01900000-0000-7000-8000-000000000004';
const URL_SETTINGS = '/v1/tenant/series/settings';
const QUERY = `${URL_SETTINGS}?business_id=${BUSINESS}`;

const staff = (role: string) => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  'x-tenant-id': TENANT,
  [ACTOR_HEADER]: encodeActor({
    kind: 'staff',
    subject_id: '01900000-0000-7000-8000-000000000050',
    tenant_id: TENANT,
    auth_time: Math.floor(Date.now() / 1000),
    session_id: '01900000-0000-7000-8000-000000000051',
  }),
  [ROLES_HEADER]: role,
});

function build(released = true) {
  const updates: { tenantId: string; input: SeriesSettingsInput }[] = [];
  const view: SeriesSettingsView = { business_id: BUSINESS, consumer_create_allowed: true, no_show_pause_threshold: 2, updated_at: null };
  const app = Fastify();
  problemHandler(app);
  registerSeriesRoutes(app, {
    spaces: {} as never,
    ports: {} as never,
    getRedis: async () => null,
    gatewayToken: () => GW,
    releaseSeriesOn: () => released,
    ops: {} as never,
    settingsOps: {
      read: async () => view,
      async update(caller, input) {
        updates.push({ tenantId: caller.tenantId, input });
        return { ...view, ...input, updated_at: '2026-12-26T00:00:00.000Z' } as SeriesSettingsView;
      },
    },
  });
  return { app, updates };
}

describe('configuração das séries (T047; REQ-SER-002/043)', () => {
  it('o Proprietário lê e altera, no formato do contrato', async () => {
    const { app, updates } = build();
    const read = await app.inject({ method: 'GET', url: QUERY, headers: staff('owner') });
    expect(read.statusCode).toBe(200);
    expect(GetSeriesSettingsResponse.safeParse(read.json()).success).toBe(true);

    const payload = { business_id: BUSINESS, no_show_pause_threshold: 3 };
    expect(UpdateSeriesSettingsBody.safeParse(payload).success).toBe(true);
    const put = await app.inject({ method: 'PUT', url: URL_SETTINGS, headers: staff('owner'), payload });
    expect(put.statusCode).toBe(200);
    expect(UpdateSeriesSettingsResponse.safeParse(put.json()).success).toBe(true);
    expect(updates).toEqual([{ tenantId: TENANT, input: payload }]);
  });

  it.each(['manager', 'receptionist', 'professional', 'support'])('%s recebe 403 na leitura e na alteração', async (role) => {
    const { app, updates } = build();
    expect((await app.inject({ method: 'GET', url: QUERY, headers: staff(role) })).statusCode).toBe(403);
    const put = await app.inject({ method: 'PUT', url: URL_SETTINGS, headers: staff(role), payload: { business_id: BUSINESS, consumer_create_allowed: false } });
    expect(put.statusCode).toBe(403);
    expect(updates).toEqual([]);
  });

  it('sem sessão responde 401 e com a flag desligada, 404', async () => {
    expect((await build().app.inject({ method: 'GET', url: QUERY })).statusCode).toBe(401);
    expect((await build(false).app.inject({ method: 'GET', url: QUERY, headers: staff('owner') })).statusCode).toBe(404);
  });

  it.each([
    ['limite 0', { business_id: BUSINESS, no_show_pause_threshold: 0 }],
    ['limite 6', { business_id: BUSINESS, no_show_pause_threshold: 6 }],
    ['nada a alterar', { business_id: BUSINESS }],
    ['campo desconhecido', { business_id: BUSINESS, consumer_create_allowed: true, outro: 1 }],
    ['sem negócio', { consumer_create_allowed: true }],
  ])('recusa corpo inválido: %s', async (_name, payload) => {
    const { app, updates } = build();
    expect((await app.inject({ method: 'PUT', url: URL_SETTINGS, headers: staff('owner'), payload })).statusCode).toBe(400);
    expect(updates).toEqual([]);
  });
});
