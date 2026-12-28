import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { GW_TOKEN, startSchedulingEnv, SVC_TOKEN, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { NOW, seed } from '../__tests__/series-seed.ts';
import { testNoteCrypto } from '../crypto.ts';
import { schedulingPlugin } from '../plugin.ts';
import { createPolicyVersion } from '../policy/versions.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const START = new Date('2026-08-03T15:00:00.000Z');
const EVAL_AT = new Date('2026-08-03T12:00:00.000Z'); // 3h antes

async function buildApp(tenancy = env.ports.tenancy) {
  const app = Fastify();
  await app.register(schedulingPlugin, {
    spaces: env.spaces,
    ports: { ...env.ports, tenancy },
    crypto: testNoteCrypto(),
    gatewayToken: GW_TOKEN,
    serviceToken: SVC_TOKEN,
  });
  await app.ready();
  return app;
}

describe('POST /v1/internal/scheduling/policy/evaluate (010)', () => {
  it('usa a política congelada (não a vigente), o sinal pago e a vertical de saúde da tenancy', async () => {
    const s = await seed(env, {});
    const tenant = s.deps.tenant;
    const [biz] = env.state.businessesByTenant.get(s.tenantId)!;
    env.state.businessesByTenant.set(s.tenantId, [
      { ...biz!, health_restrictions: true, price_display: 'never', health_deposit_cents: '5000' },
    ]);

    // Versão congelada na criação: 24h de janela gratuita, reter sinal (saúde).
    const frozenPv = await createPolicyVersion(tenant, {
      tenantId: s.tenantId,
      businessId: s.businessId,
      authorId: newId(),
      authorProfile: 'owner',
      ip: '127.0.0.1',
      requestId: newId(),
      correlationId: newId(),
      freeCancelHours: 24,
      freeRescheduleHours: 24,
      rescheduleLimit: 2,
      lateCancelFeePct: 50,
      noShowFeePct: 50,
      graceMinutes: 15,
      blockAppCancelOutsideWindow: false,
      feeForm: 'retain_deposit',
      depositKind: 'percent',
      depositValue: 0n,
      depositPaymentMinutes: 15,
      requireDepositAfterNoShows: null,
      serviceDepositModes: [],
      exceptions: [],
      validFrom: new Date(NOW.getTime() - 172_800_000),
      now: new Date(NOW.getTime() - 172_800_000),
      isHealth: true,
      healthDepositCents: 5000n,
    });

    // Versão mais nova vigente no momento da avaliação: janela gratuita de 1h (NÃO deve ser usada!).
    await createPolicyVersion(tenant, {
      tenantId: s.tenantId,
      businessId: s.businessId,
      authorId: newId(),
      authorProfile: 'owner',
      ip: '127.0.0.1',
      requestId: newId(),
      correlationId: newId(),
      freeCancelHours: 1,
      freeRescheduleHours: 1,
      rescheduleLimit: 0,
      lateCancelFeePct: 90,
      noShowFeePct: 90,
      graceMinutes: 15,
      blockAppCancelOutsideWindow: false,
      feeForm: 'retain_deposit',
      depositKind: 'percent',
      depositValue: 0n,
      depositPaymentMinutes: 15,
      requireDepositAfterNoShows: null,
      serviceDepositModes: [],
      exceptions: [],
      validFrom: new Date(NOW.getTime() - 86_400_000),
      now: new Date(NOW.getTime() - 86_400_000),
      isHealth: true,
      healthDepositCents: 5000n,
    });

    const apptId = newId();
    await tenant
      .insertInto('scheduling_appointment')
      .values({
        appointment_id: uuidToBin(apptId),
        business_id: uuidToBin(s.businessId),
        branch_id: uuidToBin(s.branchId),
        consumer_id: uuidToBin(s.consumerId),
        professional_id: uuidToBin(s.proId),
        item_kind: 'service',
        item_id: uuidToBin(s.itemId),
        occupancy_id: null,
        state: 'CONFIRMADO',
        start_at: START,
        end_at: new Date(START.getTime() + 1_800_000),
        timezone: 'America/Sao_Paulo',
        origin: 'direct',
        channel: 'consumer_app',
        consumer_chose_professional: true,
        rescheduled_from_id: null,
        frozen: JSON.stringify({
          policy_version_id: frozenPv.policy_version_id,
          deposit_paid_cents: '5000',
        }),
        price_snapshot_cents: 20000n,
        final_amount_cents: null,
        currency: 'BRL',
        recorded_offline: false,
        note: null,
        created_by: uuidToBin(s.consumerId),
        created_at: EVAL_AT,
        updated_at: EVAL_AT,
      })
      .execute();

    const app = await buildApp();
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/internal/scheduling/policy/evaluate',
        headers: { authorization: `Bearer ${SVC_TOKEN}`, [TENANT_HEADER]: s.tenantId },
        payload: { appointment_id: apptId, at: EVAL_AT.toISOString(), action: 'cancel' },
      });
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json();
      expect(body.policy_version_id).toBe(frozenPv.policy_version_id);
      expect(body.consequence.kind).toBe('health_deposit_retained');
      expect(body.consequence.retained.amount_cents).toBe(5000);
      expect(body.consequence.refunded.amount_cents).toBe(0);
    } finally {
      await app.close();
    }
  });

  it('retorna 503 quando a tenancy falha (não assume não-saúde)', async () => {
    const s = await seed(env, {});
    const tenant = s.deps.tenant;
    const pv = await createPolicyVersion(tenant, {
      tenantId: s.tenantId,
      businessId: s.businessId,
      authorId: newId(),
      authorProfile: 'owner',
      ip: '127.0.0.1',
      requestId: newId(),
      correlationId: newId(),
      freeCancelHours: 24,
      freeRescheduleHours: 24,
      rescheduleLimit: 1,
      lateCancelFeePct: 50,
      noShowFeePct: 50,
      graceMinutes: 15,
      blockAppCancelOutsideWindow: false,
      feeForm: 'retain_deposit',
      depositKind: 'percent',
      depositValue: 0n,
      depositPaymentMinutes: 15,
      requireDepositAfterNoShows: null,
      serviceDepositModes: [],
      exceptions: [],
      validFrom: new Date(NOW.getTime() - 86_400_000),
      now: new Date(NOW.getTime() - 86_400_000),
    });

    const apptId = newId();
    await tenant
      .insertInto('scheduling_appointment')
      .values({
        appointment_id: uuidToBin(apptId),
        business_id: uuidToBin(s.businessId),
        branch_id: uuidToBin(s.branchId),
        consumer_id: uuidToBin(s.consumerId),
        professional_id: uuidToBin(s.proId),
        item_kind: 'service',
        item_id: uuidToBin(s.itemId),
        occupancy_id: null,
        state: 'CONFIRMADO',
        start_at: START,
        end_at: new Date(START.getTime() + 1_800_000),
        timezone: 'America/Sao_Paulo',
        origin: 'direct',
        channel: 'consumer_app',
        consumer_chose_professional: true,
        rescheduled_from_id: null,
        frozen: JSON.stringify({ policy_version_id: pv.policy_version_id, deposit_paid_cents: '5000' }),
        price_snapshot_cents: 20000n,
        final_amount_cents: null,
        currency: 'BRL',
        recorded_offline: false,
        note: null,
        created_by: uuidToBin(s.consumerId),
        created_at: EVAL_AT,
        updated_at: EVAL_AT,
      })
      .execute();

    const downTenancy = {
      ...env.ports.tenancy,
      async getBusinessesSummary() {
        throw new Error('tenancy down');
      },
    };
    const app = await buildApp(downTenancy);
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/internal/scheduling/policy/evaluate',
        headers: { authorization: `Bearer ${SVC_TOKEN}`, [TENANT_HEADER]: s.tenantId },
        payload: { appointment_id: apptId, at: EVAL_AT.toISOString(), action: 'cancel' },
      });
      expect(res.statusCode).toBe(503);
    } finally {
      await app.close();
    }
  });
});
