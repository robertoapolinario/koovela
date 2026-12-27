import { offerUnsubscribeSecret, signOfferUnsubscribe } from '@koovela/platform-crypto';
import { AppError } from '@koovela/platform-errors';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER } from '@koovela/platform-tenancy';
import { ListOfferOptinsResponse, SetOfferOptinsResponse } from '@koovela/sdk/zod/waitlist';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { OfferOptinView } from '../idle/optin.ts';
import { registerOfferOptinRoutes, type OptinOps } from './optins.ts';
import { problemHandler } from './problem.ts';

const GW = 'gw-secret';
const CONSUMER = '01900000-0000-7000-8000-000000000010';
const BUSINESS = '01900000-0000-7000-8000-000000000020';
const secret = offerUnsubscribeSecret('chave');
const PATH = '/v1/consumer/offer-optins';
const view: OfferOptinView = { business_id: BUSINESS, business_name: 'Studio Bela', channels: ['push', 'email'] };
const headers = (kind: 'consumer' | 'staff' = 'consumer') => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  [ACTOR_HEADER]: encodeActor({ kind, subject_id: CONSUMER, auth_time: 1, session_id: BUSINESS, ...(kind === 'staff' ? { tenant_id: BUSINESS } : {}) }),
  [ROLES_HEADER]: kind,
});

function build(over: Partial<OptinOps> = {}, key: string | undefined = secret) {
  const calls: unknown[] = [];
  const app = Fastify({ routerOptions: { maxParamLength: 100 } });
  problemHandler(app);
  registerOfferOptinRoutes(app, {
    spaces: {} as never,
    ports: {} as never,
    gatewayToken: () => GW,
    releaseIdleOn: () => true,
    unsubscribeSecret: () => key,
    ops: {
      list: async () => [view],
      forBusiness: async (_c, id) => (id === BUSINESS ? { ...view, channels: [] } : null),
      set: async (i) => (calls.push(i), { ...view, channels: i.channels }),
      unsubscribe: async (target) => void calls.push(target),
      ...over,
    },
  });
  return { app, calls };
}

describe('consentimento de ofertas (T033)', () => {
  it('lista por estabelecimento e canal, ou só o negócio da confirmação', async () => {
    const { app } = build();
    const all = await app.inject({ url: PATH, headers: headers() });
    expect(ListOfferOptinsResponse.parse(all.json())).toEqual({ items: [view] });
    expect((await app.inject({ url: `${PATH}?business_id=${BUSINESS}`, headers: headers() })).json()).toEqual({ items: [{ ...view, channels: [] }] });
    expect((await app.inject({ url: `${PATH}?business_id=${CONSUMER}`, headers: headers() })).json()).toEqual({ items: [] });
  });

  it('registra os canais com a versão do texto', async () => {
    const { app, calls } = build();
    const r = await app.inject({ method: 'PUT', url: PATH, headers: headers(), payload: { business_id: BUSINESS, channels: ['push'], text_version: 'offers-confirm-v1', device: 'consumer_app' } });
    expect(r.statusCode).toBe(200);
    expect(SetOfferOptinsResponse.parse(r.json()).channels).toEqual(['push']);
    expect(calls).toEqual([expect.objectContaining({ consumerId: CONSUMER, businessId: BUSINESS, channels: ['push'], textVersion: 'offers-confirm-v1', device: 'consumer_app' })]);
  });

  it('recusa WhatsApp, falta da versão do texto e quem não é consumidor', async () => {
    const { app, calls } = build();
    const put = (payload: object, kind: 'consumer' | 'staff' = 'consumer') => app.inject({ method: 'PUT', url: PATH, headers: headers(kind), payload });
    expect((await put({ business_id: BUSINESS, channels: ['whatsapp'], text_version: 'v1' })).statusCode).toBe(400);
    expect((await put({ business_id: BUSINESS, channels: ['push'] })).statusCode).toBe(400);
    expect((await put({ business_id: BUSINESS, channels: ['push'], text_version: 'v1' }, 'staff')).statusCode).toBe(401);
    expect((await app.inject({ url: PATH })).statusCode).toBe(401);
    expect(calls).toEqual([]);
  });

  it('em saúde responde 409', async () => {
    const { app } = build({ set: async () => Promise.reject(new AppError('idle.not_allowed_in_health', 409)) });
    const r = await app.inject({ method: 'PUT', url: PATH, headers: headers(), payload: { business_id: BUSINESS, channels: ['push'], text_version: 'v1' } });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({ code: 'idle.not_allowed_in_health' });
  });

  it('descadastra pelo link, sem login; link alterado ou sem segredo não vale', async () => {
    const target = { tenantId: BUSINESS, consumerId: CONSUMER, businessId: BUSINESS, channel: 'sms' } as const;
    const url = (signed: string) => `/v1/public/offer-optins/unsubscribe/${signed}`;
    const signed = signOfferUnsubscribe(target, secret);
    const { app, calls } = build();
    expect((await app.inject({ method: 'POST', url: url(signed) })).statusCode).toBe(204);
    expect(calls).toEqual([target]);
    const bad = await app.inject({ method: 'POST', url: url(`${signed.slice(0, -2)}AA`) });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ code: 'optin.invalid_signature' });
    expect((await build({}, '').app.inject({ method: 'POST', url: url(signed) })).statusCode).toBe(400);
  });
});
