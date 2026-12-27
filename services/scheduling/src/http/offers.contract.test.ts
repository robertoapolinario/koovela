import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { AppError } from '@koovela/platform-errors';
import { AcceptOfferResponse, GetOfferResponse } from '@koovela/sdk/zod/waitlist';
import { withFlag } from '@koovela/testing/with-flag';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { OfferView } from '../offers/accept.ts';
import { registerOfferRoutes, type OfferOps } from './offers.ts';
import { problemHandler } from './problem.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

const GW = 'gw-secret';
const [TENANT, OTHER] = ['01900000-0000-7000-8000-000000000001', '01900000-0000-7000-8000-000000000009'];
const CONSUMER = '01900000-0000-7000-8000-000000000010';
const OFFER = '01900000-0000-7000-8000-000000000088';
const START = '2026-08-03T17:00:00.000Z';
const URL = `/v1/consumer/offers/${OFFER}`;

const view: OfferView = {
  offer_id: OFFER, state: 'sent', business_name: 'Studio Bela', business_slug: 'studio-bela', branch_name: 'Pinheiros', item_name: 'Corte', timezone: 'America/Sao_Paulo',
  expires_at: '2026-08-03T13:15:00.000Z', price: { amount_cents: 17000, currency: 'BRL' }, deposit: null,
  options: [{ offer_id: OFFER, start_at: START, professional_name: 'Ana Souza' }],
};
const headers = (kind: 'consumer' | 'staff' = 'consumer') => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  [ACTOR_HEADER]: encodeActor({ kind, subject_id: CONSUMER, auth_time: 1, session_id: OFFER, ...(kind === 'staff' ? { tenant_id: TENANT } : {}) }),
  [ROLES_HEADER]: kind,
  ...(kind === 'staff' ? { [TENANT_HEADER]: TENANT } : {}),
});

function build(over: Partial<OfferOps> = {}, released: (tenantId?: string) => boolean = () => true) {
  const calls: unknown[] = [];
  const app = Fastify();
  problemHandler(app);
  // A oferta é do segundo tenant: o primeiro responde que não a conhece.
  const only = (tenantId: string) => {
    if (tenantId !== TENANT) throw new AppError('offer.not_found', 404);
  };
  registerOfferRoutes(app, {
    spaces: {} as never,
    ports: {} as never,
    getRedis: async () => null,
    gatewayToken: () => GW,
    releaseWaitlistOn: ({ tenantId }) => released(tenantId),
    ops: {
      tenantsOf: async () => [OTHER, TENANT],
      get: async (i) => (only(i.tenantId), view),
      accept: async (i) => (only(i.tenantId), calls.push(i), { appointment_id: OFFER, state: 'RASCUNHO', start_at: START, hold_expires_at: START } as never),
      dismiss: async (i) => (only(i.tenantId), void calls.push(i)),
      ...over,
    },
  });
  return { app, calls };
}

withFlag('scheduling.waitlist', [true, false], (on) => {
  it('GET devolve a oferta do contrato (T014)', async () => {
    const r = await build({}, () => on).app.inject({ url: URL, headers: headers() });
    expect(r.statusCode).toBe(on ? 200 : 404);
    if (on) expect(GetOfferResponse.parse(r.json())).toMatchObject({ offer_id: OFFER });
  });
});

describe('aceitar e dispensar', () => {
  it('aceita com o horário escolhido, uma vez por Idempotency-Key', async () => {
    const { app, calls } = build();
    const send = () => app.inject({ method: 'POST', url: `${URL}/accept`, headers: { ...headers(), 'idempotency-key': 'k1' }, payload: { start_at: START, channel: 'consumer_app' } });
    const [first, again] = [await send(), await send()];
    expect([first.statusCode, again.statusCode]).toEqual([201, 201]);
    expect(AcceptOfferResponse.parse(first.json())).toMatchObject({ state: 'RASCUNHO' });
    expect(calls).toEqual([expect.objectContaining({ tenantId: TENANT, consumerId: CONSUMER, offerId: OFFER, startAt: START, channel: 'consumer_app' })]);
  });

  it.each([
    ['offer.slot_already_filled', 409, 'A vaga já foi preenchida'],
    ['offer.expired', 410, 'O prazo da vaga acabou'],
  ] as const)('%s vira %i com o texto da tela', async (code, status, title) => {
    const { app } = build({ accept: async () => Promise.reject(new AppError(code, status)) });
    const r = await app.inject({ method: 'POST', url: `${URL}/accept`, headers: { ...headers(), 'idempotency-key': 'k2' } });
    expect(r.statusCode).toBe(status);
    expect(r.json()).toMatchObject({ code, title });
  });

  it('dispensa com 204; oferta de outra pessoa responde 404', async () => {
    const { app, calls } = build();
    expect((await app.inject({ method: 'POST', url: `${URL}/dismiss`, headers: headers() })).statusCode).toBe(204);
    expect(calls).toHaveLength(1);
    const none = build({ tenantsOf: async () => [OTHER] });
    expect((await none.app.inject({ url: URL, headers: headers() })).json()).toMatchObject({ code: 'offer.not_found' });
  });

  it('exige consumidor, chave de idempotência e corpo válido', async () => {
    const { app } = build();
    expect((await app.inject({ url: URL, headers: headers('staff') })).statusCode).toBe(401);
    expect((await app.inject({ url: URL })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: `${URL}/accept`, headers: headers() })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: `${URL}/accept`, headers: { ...headers(), 'idempotency-key': 'k3' }, payload: { start_at: 'amanhã' } })).statusCode).toBe(400);
  });
});
