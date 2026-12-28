import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import {
  GW_TOKEN,
  startSchedulingEnv,
  SVC_TOKEN,
  type SchedulingEnv,
} from '../__tests__/scheduling-env.ts';
import { NOW, seed, type Seeded } from '../__tests__/series-seed.ts';
import { testNoteCrypto } from '../crypto.ts';
import { schedulingPlugin } from '../plugin.ts';
import { materializeSeries } from '../series/materializer.ts';
import { localPolicyPort } from './port.ts';
import { createPolicyVersion } from './versions.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const on = () => true;
const off = () => false;

async function withPolicy(
  s: Seeded,
  opts: {
    readonly mode: 'none' | 'all' | 'new_or_recent_no_show';
    readonly consumerException?: boolean;
  },
) {
  await createPolicyVersion(s.deps.tenant, {
    tenantId: s.tenantId,
    businessId: s.businessId,
    authorId: newId(),
    authorProfile: 'owner',
    ip: '127.0.0.1',
    requestId: newId(),
    correlationId: newId(),
    freeCancelHours: 24,
    freeRescheduleHours: 0,
    rescheduleLimit: null,
    lateCancelFeePct: 0,
    noShowFeePct: 0,
    graceMinutes: 15,
    blockAppCancelOutsideWindow: false,
    feeForm: 'record_only',
    depositKind: 'percent',
    depositValue: 30n,
    depositPaymentMinutes: 15,
    requireDepositAfterNoShows: null,
    serviceDepositModes: [{ service_id: s.itemId, mode: opts.mode }],
    exceptions: opts.consumerException
      ? [{ target_kind: 'consumer', target_id: s.consumerId, scope: 'deposit' }]
      : [],
    validFrom: new Date(NOW.getTime() - 86_400_000),
    now: new Date(NOW.getTime() - 86_400_000),
  });
}

function ask(s: Seeded, port: ReturnType<typeof localPolicyPort>) {
  return port.getActivePolicyVersion!({
    tenantId: s.tenantId,
    businessId: s.businessId,
    branchId: s.branchId,
    itemKind: 'service',
    itemId: s.itemId,
    at: NOW,
    consumerId: s.consumerId,
    priceCents: 8000n,
  });
}

describe('porta de política da 010 em produção (012 T028)', () => {
  it('sem a flag scheduling.policy não responde; sem payments.enabled não exige sinal; com as duas, cobra 30% do preço', async () => {
    const s = await seed(env, {});
    await withPolicy(s, { mode: 'all' });

    expect(
      await ask(s, localPolicyPort({ spaces: () => env.spaces, policyOn: off, paymentsOn: on })),
    ).toBeNull();

    const noPayments = await ask(
      s,
      localPolicyPort({ spaces: () => env.spaces, policyOn: on, paymentsOn: off }),
    );
    expect(noPayments).toMatchObject({ requires_payment: false, deposit_cents: null });
    expect(noPayments?.policy_version_id).toBeTruthy();

    const full = await ask(
      s,
      localPolicyPort({ spaces: () => env.spaces, tenancy: () => env.ports.tenancy, policyOn: on, paymentsOn: on }),
    );
    expect(full).toMatchObject({
      requires_payment: true,
      deposit_cents: 2400n,
      free_cancel_until_hours: 24,
    });
  });

  it('exceção do consumidor dispensa o sinal; "só consumidor novo" deixa de cobrar quem já concluiu um atendimento', async () => {
    const port = localPolicyPort({ spaces: () => env.spaces, tenancy: () => env.ports.tenancy, policyOn: on, paymentsOn: on });

    const exempt = await seed(env, {});
    await withPolicy(exempt, { mode: 'all', consumerException: true });
    expect(await ask(exempt, port)).toMatchObject({ requires_payment: false });

    const s = await seed(env, {});
    await withPolicy(s, { mode: 'new_or_recent_no_show' });
    expect(await ask(s, port)).toMatchObject({ requires_payment: true, deposit_cents: 2400n });

    await materializeSeries(s.deps, {
      tenantId: s.tenantId,
      seriesId: s.seriesId,
      correlationId: newId(),
    });
    const appt = await s.deps.tenant
      .selectFrom('scheduling_appointment')
      .select('appointment_id')
      .where('consumer_id', '=', uuidToBin(s.consumerId))
      .executeTakeFirstOrThrow();
    await s.deps.tenant
      .updateTable('scheduling_appointment')
      .set({ state: 'CONCLUIDO' })
      .where('appointment_id', '=', appt.appointment_id)
      .execute();
    expect(await ask(s, port)).toMatchObject({ requires_payment: false, deposit_cents: null });
  });

  it('payment-context devolve o sinal congelado como valor a cobrar; sem ele, o valor cheio', async () => {
    const s = await seed(env, {});
    await materializeSeries(s.deps, {
      tenantId: s.tenantId,
      seriesId: s.seriesId,
      correlationId: newId(),
    });
    const [withDeposit, withoutDeposit] = await s.deps.tenant
      .selectFrom('scheduling_appointment')
      .select(['appointment_id', 'frozen'])
      .where('consumer_id', '=', uuidToBin(s.consumerId))
      .orderBy('start_at')
      .limit(2)
      .execute();
    const frozen =
      typeof withDeposit!.frozen === 'string'
        ? JSON.parse(withDeposit!.frozen)
        : withDeposit!.frozen;
    await s.deps.tenant
      .updateTable('scheduling_appointment')
      .set({
        state: 'PENDENTE_PAGAMENTO',
        frozen: JSON.stringify({ ...frozen, deposit_due_cents: '2400' }),
      })
      .where('appointment_id', '=', withDeposit!.appointment_id)
      .execute();

    const app = Fastify();
    await app.register(schedulingPlugin, {
      spaces: env.spaces,
      ports: env.ports,
      crypto: testNoteCrypto(),
      gatewayToken: GW_TOKEN,
      serviceToken: SVC_TOKEN,
    });
    await app.ready();
    const get = (id: Buffer) =>
      app.inject({
        method: 'GET',
        url: `/v1/internal/scheduling/appointments/${binToUuid(id)}/payment-context`,
        headers: { authorization: `Bearer ${SVC_TOKEN}`, [TENANT_HEADER]: s.tenantId },
      });

    const a = await get(withDeposit!.appointment_id);
    expect(a.statusCode, a.body).toBe(200);
    expect(a.json()).toMatchObject({
      state: 'PENDENTE_PAGAMENTO',
      amount_cents: 8000,
      amount_due_cents: 2400,
      charge_kind: 'deposit',
      branch_id: s.branchId,
    });

    const b = await get(withoutDeposit!.appointment_id);
    expect(b.json()).toMatchObject({
      amount_cents: 8000,
      amount_due_cents: 8000,
      charge_kind: 'full',
    });
    await app.close();
  });
});
