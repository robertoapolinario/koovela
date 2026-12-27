import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { AppError } from '@koovela/platform-errors';
import { JoinWaitlistBody, JoinWaitlistResponse, ListMyWaitlistResponse } from '@koovela/sdk/zod/waitlist';
import { withFlag } from '@koovela/testing/with-flag';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { JoinWaitlistInput, WaitlistEntryView } from '../waitlist/entry.ts';
import { problemHandler } from './problem.ts';
import { registerWaitlistRoutes, type WaitlistOps } from './waitlist.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

const GW = 'gw-secret';
const TENANT = '01900000-0000-7000-8000-000000000001';
const OTHER_TENANT = '01900000-0000-7000-8000-000000000009';
const BRANCH = '01900000-0000-7000-8000-000000000002';
const ITEM = '01900000-0000-7000-8000-000000000003';
const CONSUMER = '01900000-0000-7000-8000-000000000010';
const ENTRY = '01900000-0000-7000-8000-000000000077';
const JOIN = '/v1/consumer/businesses/studio-bela/waitlist';

const entry = (over: Partial<WaitlistEntryView> = {}): WaitlistEntryView => ({
  entry_id: ENTRY,
  state: 'active',
  business_name: 'Studio Bela',
  business_slug: 'studio-bela',
  branch_id: BRANCH,
  branch_name: 'Pinheiros',
  item_kind: 'service',
  item_id: ITEM,
  item_name: 'Corte',
  professional_id: null,
  professional_name: null,
  period_from: '2026-08-01',
  period_to: '2026-08-08',
  day_window: { from: '08:00', to: '12:00' },
  position: 2,
  queued_at: '2026-08-01T10:00:00.000Z',
  ...over,
});
const body = { branch_id: BRANCH, item_kind: 'service', item_id: ITEM, professional_id: null, period_from: '2026-08-01', period_to: '2026-08-08', day_window: { from: '08:00', to: '12:00' } };
const headers = (kind: 'consumer' | 'staff' = 'consumer') => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  [TENANT_HEADER]: TENANT,
  [ACTOR_HEADER]: encodeActor({ kind, subject_id: CONSUMER, auth_time: 1, session_id: ENTRY, ...(kind === 'staff' ? { tenant_id: TENANT } : {}) }),
  [ROLES_HEADER]: kind,
});

function build(released: (tenantId?: string) => boolean = () => true, over: Partial<WaitlistOps> = {}) {
  const joined: JoinWaitlistInput[] = [];
  const left: string[] = [];
  const app = Fastify();
  problemHandler(app);
  registerWaitlistRoutes(app, {
    spaces: {} as never,
    ports: {} as never,
    getRedis: async () => null,
    gatewayToken: () => GW,
    releaseWaitlistOn: ({ tenantId }) => released(tenantId),
    ops: {
      join: async (input) => (joined.push(input), entry()),
      tenantsOf: async (c) => (c === CONSUMER ? [TENANT, OTHER_TENANT] : []),
      list: async (tenantId) => (tenantId === TENANT ? [entry()] : [entry({ business_name: 'Barba & Cia', queued_at: '2026-07-31T10:00:00.000Z' })]),
      tenantOfEntry: async (c, e) => (c === CONSUMER && e === ENTRY ? TENANT : null),
      leave: async (i) => void left.push(i.entryId),
      ...over,
    },
  });
  return { app, joined, left };
}

describe('contrato waitlist-idle.openapi.yaml (T009)', () => {
  it('joinWaitlist: 201 com a posição, uma vez por Idempotency-Key', async () => {
    expect(JoinWaitlistBody.safeParse(body).success).toBe(true);
    const { app, joined } = build();
    const send = () => app.inject({ method: 'POST', url: JOIN, headers: { ...headers(), 'idempotency-key': 'k1' }, payload: body });
    const [first, second] = [await send(), await send()];
    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    expect(JoinWaitlistResponse.parse(first.json())).toEqual(entry());
    expect(joined).toHaveLength(1);
    expect(joined[0]).toMatchObject({ tenantId: TENANT, slug: 'studio-bela', consumerId: CONSUMER, periodTo: '2026-08-08', dayWindow: { from: '08:00', to: '12:00' } });
  });

  it('joinWaitlist: recusa sem chave, sem conta, equipe, corpo inválido e a 4ª fila', async () => {
    const { app, joined } = build();
    const post = (h: Record<string, string>, payload: object = body) => app.inject({ method: 'POST', url: JOIN, headers: h, payload });
    const key = { 'idempotency-key': 'k2' };
    expect((await post(headers())).statusCode).toBe(400);
    expect((await post({ [GATEWAY_TOKEN_HEADER]: GW, [TENANT_HEADER]: TENANT, ...key })).statusCode).toBe(401);
    expect((await post({ ...headers('staff'), ...key })).statusCode).toBe(401);
    for (const bad of [{ ...body, period_to: '08/08/2026' }, { ...body, day_window: { from: '8h', to: '12:00' } }, { ...body, extra: 1 }]) {
      expect((await post({ ...headers(), ...key }, bad)).statusCode).toBe(400);
    }
    expect(joined).toEqual([]);

    const full = build(undefined, { join: async () => Promise.reject(new AppError('waitlist.limit_reached', 409)) });
    const r = await full.app.inject({ method: 'POST', url: JOIN, headers: { ...headers(), ...key }, payload: body });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ code: 'waitlist.limit_reached', title: 'Limite de filas atingido' });
  });

  it('listMyWaitlist: junta os negócios, da entrada mais antiga para a mais nova', async () => {
    const r = await build().app.inject({ method: 'GET', url: '/v1/consumer/waitlist', headers: headers() });
    expect(r.statusCode).toBe(200);
    expect(ListMyWaitlistResponse.parse(r.json()).items.map((i) => i.business_name)).toEqual(['Barba & Cia', 'Studio Bela']);
    expect((await build().app.inject({ method: 'GET', url: '/v1/consumer/waitlist' })).statusCode).toBe(401);
  });

  it('leaveWaitlist: 204 na própria entrada, 404 na de outra pessoa', async () => {
    const { app, left } = build();
    expect((await app.inject({ method: 'DELETE', url: `/v1/consumer/waitlist/${ENTRY}`, headers: headers() })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url: `/v1/consumer/waitlist/${ITEM}`, headers: headers() })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: '/v1/consumer/waitlist/x', headers: headers() })).statusCode).toBe(400);
    expect(left).toEqual([ENTRY]);
  });
});

withFlag('scheduling.waitlist', [true, false], (on) => {
  it(`fila de espera ${on ? 'ligada' : 'desligada'} (T043)`, async () => {
    const { app, joined, left } = build(() => on);
    const post = await app.inject({ method: 'POST', url: JOIN, headers: { ...headers(), 'idempotency-key': 'f' }, payload: body });
    const list = await app.inject({ method: 'GET', url: '/v1/consumer/waitlist', headers: headers() });
    const leave = await app.inject({ method: 'DELETE', url: `/v1/consumer/waitlist/${ENTRY}`, headers: headers() });
    expect(post.statusCode).toBe(on ? 201 : 404);
    expect(joined).toHaveLength(on ? 1 : 0);
    expect((list.json() as { items: unknown[] }).items).toHaveLength(on ? 2 : 0);
    // Quem já entrou consegue sair mesmo com a função desligada.
    expect(leave.statusCode).toBe(204);
    expect(left).toEqual([ENTRY]);
  });
});
