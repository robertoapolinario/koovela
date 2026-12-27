import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { GW_TOKEN, startSchedulingEnv, SVC_TOKEN, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import type { ResolvedComboPlan } from '../clients/catalog.ts';
import { testNoteCrypto } from '../crypto.ts';
import { schedulingPlugin } from '../plugin.ts';
import { allocateProportionally } from './commission-items.ts';

/** T023 da 012 (REQ-PAG-043): entrada do cálculo de comissão que a 009 informa no contexto de pagamento. */
const BRANCH = newId();
const RULE = newId();
const SETTINGS = newId();
const COMBO = newId();
const CUT = newId();
const BEARD = newId();
const CREATED = new Date('2026-12-01T12:00:00.000Z');

let env: SchedulingEnv;
let app: FastifyInstance;
let tenantId: string;
let catalogDown = false;
const askedAt = new Set<string>();

const brl = (cents: bigint) => ({ amount_cents: cents, currency: 'BRL' });

const step = (position: number, serviceId: string, share: bigint) => ({
  position,
  service_id: serviceId,
  service_version_id: newId(),
  duration_min: 30,
  prep_min: 0,
  cleanup_min: 0,
  discount_share: brl(share),
});

const plan: ResolvedComboPlan = {
  combo_version_id: newId(),
  professional_rule: 'same_for_all',
  gap_min: 0,
  price: brl(10_000n),
  steps: [step(1, CUT, 600n), step(2, BEARD, 400n)],
};

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: false });
  tenantId = await env.provision();
  app = Fastify();
  await app.register(schedulingPlugin, {
    spaces: env.spaces,
    ports: {
      ...env.ports,
      catalog: {
        ...env.ports.catalog,
        getComboPlan: async ({ at }) => {
          if (catalogDown) throw new Error('catálogo fora do ar');
          askedAt.add(at.toISOString());
          return plan;
        },
        getServiceVersionAt: async ({ serviceId, at }) => {
          askedAt.add(at.toISOString());
          return {
            service_id: serviceId,
            service_version_id: newId(),
            duration_min: 30,
            prep_min: 0,
            cleanup_min: 0,
            price: brl(serviceId === CUT ? 6_600n : 4_400n),
          };
        },
      },
    },
    crypto: testNoteCrypto(),
    gatewayToken: GW_TOKEN,
    serviceToken: SVC_TOKEN,
  });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await env?.stop();
});

async function seed(opts: {
  readonly kind: 'service' | 'combo';
  readonly itemId: string;
  readonly createdAt: Date;
  readonly from?: string;
  readonly loyalty?: bigint;
}): Promise<string> {
  const id = newId();
  const tenant = env.spaces.tenant(tenantId);
  await tenant
    .insertInto('scheduling_appointment')
    .values({
      appointment_id: uuidToBin(id),
      business_id: uuidToBin(newId()),
      branch_id: uuidToBin(BRANCH),
      consumer_id: uuidToBin(newId()),
      subject_id: null,
      professional_id: uuidToBin(newId()),
      item_kind: opts.kind,
      item_id: uuidToBin(opts.itemId),
      start_at: new Date('2027-01-10T12:00:00.000Z'),
      end_at: new Date('2027-01-10T13:00:00.000Z'),
      timezone: 'America/Sao_Paulo',
      state: 'PENDENTE_PAGAMENTO',
      origin_ref: null,
      origin: 'direct',
      channel: 'consumer_web',
      consumer_chose_professional: true,
      note: null,
      occupancy_id: null,
      rescheduled_from_id: opts.from ? uuidToBin(opts.from) : null,
      price_snapshot_cents: 10_000n,
      currency: 'BRL',
      gift_card_id: null,
      campaign_id: null,
      loyalty_redemption_id: null,
      final_amount_cents: null,
      loyalty_discount_cents: opts.loyalty ?? 0n,
      frozen: JSON.stringify({ commission_rule_version_id: RULE, commission_settings_version_id: SETTINGS }),
      checked_in_at: null,
      checked_out_at: null,
      created_by: uuidToBin(newId()),
      created_at: opts.createdAt,
    })
    .execute();
  return id;
}

async function paymentContext(id: string) {
  const res = await app.inject({
    method: 'GET',
    url: `/v1/internal/scheduling/appointments/${id}/payment-context`,
    headers: { authorization: `Bearer ${SVC_TOKEN}`, [TENANT_HEADER]: tenantId },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}

describe('comissão no contexto de pagamento (REQ-PAG-043)', () => {
  it('serviço avulso: preço cheio, desconto de fidelidade e versões congeladas', async () => {
    const body = await paymentContext(
      await seed({ kind: 'service', itemId: CUT, createdAt: CREATED, loyalty: 1_500n }),
    );
    expect(body.loyalty_discount_cents).toBe(1_500);
    expect(body.commission).toEqual({
      settings_version_id: SETTINGS,
      priced_at: CREATED.toISOString(),
      items: [
        { position: 1, service_id: CUT, full_price_cents: 10_000, discount_cents: 1_500, rule_version_id: RULE },
      ],
    });
  });

  it('combo: rateio do catálogo por etapa mais o desconto de fidelidade proporcional', async () => {
    const body = await paymentContext(
      await seed({ kind: 'combo', itemId: COMBO, createdAt: CREATED, loyalty: 1_001n }),
    );
    expect(body.commission.items).toEqual([
      { position: 1, service_id: CUT, full_price_cents: 6_600, discount_cents: 1_200, rule_version_id: RULE },
      { position: 2, service_id: BEARD, full_price_cents: 4_400, discount_cents: 801, rule_version_id: null },
    ]);
  });

  it('remarcado usa o catálogo e a regra da data do agendamento original', async () => {
    const original = await seed({ kind: 'combo', itemId: COMBO, createdAt: CREATED });
    const middle = await seed({
      kind: 'combo',
      itemId: COMBO,
      createdAt: new Date('2026-12-10T12:00:00.000Z'),
      from: original,
    });
    const last = await seed({
      kind: 'combo',
      itemId: COMBO,
      createdAt: new Date('2026-12-20T12:00:00.000Z'),
      from: middle,
    });
    askedAt.clear();
    const body = await paymentContext(last);
    expect(body.commission.priced_at).toBe(CREATED.toISOString());
    expect([...askedAt]).toEqual([CREATED.toISOString()]);
  });

  it('sem o catálogo, o combo responde comissão nula e o resto do contexto continua', async () => {
    const id = await seed({ kind: 'combo', itemId: COMBO, createdAt: CREATED });
    catalogDown = true;
    try {
      const body = await paymentContext(id);
      expect(body.commission).toBeNull();
      expect(body.amount_due_cents).toBe(10_000);
    } finally {
      catalogDown = false;
    }
  });

  it('a divisão proporcional sempre soma o total, com o resto na última parte', () => {
    expect(allocateProportionally(100n, [1n, 1n, 1n])).toEqual([33n, 33n, 34n]);
    expect(allocateProportionally(100n, [0n, 0n])).toEqual([0n, 100n]);
  });
});
