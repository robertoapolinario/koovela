import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { BookFromWaitlistResponse, GetWaitlistSettingsResponse, ListBranchWaitlistResponse, SetWaitlistSettingsBody } from '@koovela/sdk/zod/waitlist';
import { withFlag } from '@koovela/testing/with-flag';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { BookFromWaitlistInput, BranchWaitlistView } from '../waitlist/staff.ts';
import { problemHandler } from './problem.ts';
import { registerWaitlistStaffRoutes } from './waitlist-staff.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

const GW = 'gw-secret';
const id = (n: number) => `01900000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const [TENANT, BRANCH, ITEM, STAFF, ENTRY, PRO, BUSINESS, APPT] = [1, 2, 3, 10, 77, 20, 30, 40].map(id) as [string, string, string, string, string, string, string, string];
const START = '2026-08-03T17:30:00.000Z';

const queue: BranchWaitlistView = {
  timezone: 'America/Sao_Paulo',
  waiting_count: 1,
  entries: [
    {
      entry_id: ENTRY, consumer_name: 'Gi Matos', consumer_phone: '+5511988880103', item_kind: 'service', item_id: ITEM, item_name: 'Corte', professional_id: null, professional_name: null,
      period_from: '2026-08-01', period_to: '2026-08-08', day_window: null, queued_at: '2026-08-01T10:00:00.000Z',
    },
  ],
  openings: [{ date: '2026-08-03', professional_id: PRO, professional_name: 'Ana Souza', starts: [START], entry_ids: [ENTRY] }],
};

const headers = (role: string, extra: Record<string, string> = {}) => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  [TENANT_HEADER]: TENANT,
  [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: STAFF, auth_time: 1, session_id: ENTRY, tenant_id: TENANT }),
  [ROLES_HEADER]: role,
  [BRANCH_SCOPE_HEADER]: BRANCH,
  ...extra,
});

function build(on = true) {
  const booked: BookFromWaitlistInput[] = [];
  const saved: unknown[] = [];
  const app = Fastify();
  problemHandler(app);
  registerWaitlistStaffRoutes(app, {
    spaces: {} as never,
    ports: {} as never,
    getRedis: async () => null,
    getNoteCrypto: () => ({}) as never,
    gatewayToken: () => GW,
    releaseWaitlistOn: () => on,
    ops: {
      list: async () => queue,
      book: async (_c, input) => (booked.push(input), { appointment_id: APPT, state: 'CONFIRMADO', start_at: START } as never),
      readSettings: async (_t, business_id) => ({ business_id, auto_offer_enabled: true }),
      saveSettings: async (_c, input) => (saved.push(input), input),
    },
  });
  return { app, booked, saved };
}
const LIST = `/v1/tenant/waitlist?branch_id=${BRANCH}`;
const BOOK = `/v1/tenant/waitlist/${ENTRY}/book`;
const SETTINGS = '/v1/tenant/waitlist/settings';

describe('contrato waitlist-idle.openapi.yaml, parte da equipe (T021)', () => {
  it('listBranchWaitlist: 200 para a recepção; 401 sem credencial, 403 para o profissional, 400 com data inválida', async () => {
    const { app } = build();
    const get = (url: string, h: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers: h });
    const ok = await get(`${LIST}&date=2026-08-01`, headers('receptionist'));
    expect(ok.statusCode).toBe(200);
    expect(ListBranchWaitlistResponse.parse(ok.json())).toEqual(queue);
    expect((await get(LIST)).statusCode).toBe(401);
    expect((await get(LIST, headers('professional'))).statusCode).toBe(403);
    expect((await get(`${LIST}&date=01/08/2026`, headers('receptionist'))).statusCode).toBe(400);
  });

  it('bookFromWaitlist: 201 uma vez por Idempotency-Key; recusa sem chave, sem início e sem papel', async () => {
    const { app, booked } = build();
    const post = (h: Record<string, string>, payload: object = { start: START, professional_id: PRO }) => app.inject({ method: 'POST', url: BOOK, headers: h, payload });
    const key = { 'idempotency-key': 'k1' };
    const [first, second] = [await post(headers('receptionist', key)), await post(headers('receptionist', key))];
    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    expect(BookFromWaitlistResponse.parse(first.json())).toMatchObject({ appointment_id: APPT, state: 'CONFIRMADO' });
    expect(booked).toHaveLength(1);
    expect(booked[0]).toMatchObject({ entryId: ENTRY, startIso: START, professionalId: PRO });
    expect((await post(headers('receptionist'))).statusCode).toBe(400);
    expect((await post(headers('receptionist', { 'idempotency-key': 'k2' }), {})).statusCode).toBe(400);
    expect((await post(headers('professional', key))).statusCode).toBe(403);
    expect((await post(key)).statusCode).toBe(401);
  });

  it('configuração: a recepção lê, só o Proprietário grava', async () => {
    const { app, saved } = build();
    const read = await app.inject({ method: 'GET', url: `${SETTINGS}?business_id=${BUSINESS}`, headers: headers('receptionist') });
    expect(GetWaitlistSettingsResponse.parse(read.json())).toEqual({ business_id: BUSINESS, auto_offer_enabled: true });
    const payload = { business_id: BUSINESS, auto_offer_enabled: false };
    expect(SetWaitlistSettingsBody.safeParse(payload).success).toBe(true);
    const put = (role: string, body: object = payload) => app.inject({ method: 'PUT', url: SETTINGS, headers: headers(role), payload: body });
    expect((await put('manager')).statusCode).toBe(403);
    expect((await put('owner', { business_id: BUSINESS })).statusCode).toBe(400);
    expect((await put('owner')).json()).toEqual(payload);
    expect(saved).toEqual([payload]);
  });
});

withFlag('scheduling.waitlist', [true, false], (on) => {
  it(`fila da equipe ${on ? 'ligada' : 'desligada'} (T043)`, async () => {
    const { app, booked } = build(on);
    const list = await app.inject({ method: 'GET', url: LIST, headers: headers('owner') });
    const book = await app.inject({ method: 'POST', url: BOOK, headers: headers('owner', { 'idempotency-key': 'f' }), payload: { start: START } });
    expect([list.statusCode, book.statusCode]).toEqual(on ? [200, 201] : [404, 404]);
    expect(booked).toHaveLength(on ? 1 : 0);
  });
});
