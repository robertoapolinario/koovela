import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { confirmMyAppointment } from '../appointments/confirm.ts';
import { createDraftAppointment } from '../appointments/create.ts';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { NOW, seed } from '../__tests__/series-seed.ts';
import { testNoteCrypto } from '../crypto.ts';
import { cancelFeesCents } from '../series/scope.ts';
import { resolveBusinessHealth } from './consequence.ts';
import { policyNoShowConsumer } from './on-no-show.ts';
import { localPolicyPort } from './port.ts';
import { createPolicyVersion } from './versions.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const CLOCK = new Date('2026-08-03T12:00:00.000Z');
const START_ISO = '2026-08-03T15:00:00.000Z';

async function setupHealthAppointment(depositPaidCents: bigint) {
  const s = await seed(env, {});
  const tenant = s.deps.tenant;
  const [biz] = env.state.businessesByTenant.get(s.tenantId)!;
  env.state.businessesByTenant.set(s.tenantId, [
    {
      ...biz!,
      health_restrictions: true,
      price_display: 'never',
      health_deposit_cents: depositPaidCents.toString(),
    },
  ]);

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
    isHealth: true,
    healthDepositCents: depositPaidCents,
  });

  const ports = {
    ...env.ports,
    policy: localPolicyPort({
      spaces: () => env.spaces,
      tenancy: () => env.ports.tenancy,
      policyOn: () => true,
      paymentsOn: () => true,
    }),
  };

  const consumerId = newId();
  const draft = await createDraftAppointment(
    { tenant, projections: env.spaces.projections, ports, getRedis: async () => env.redis, now: () => CLOCK },
    {
      tenantId: s.tenantId,
      slug: `slug-${s.tenantId.slice(0, 8)}`,
      consumerId,
      branchId: s.branchId,
      itemKind: 'service',
      itemId: s.itemId,
      professionalId: s.proId,
      startIso: START_ISO,
      src: 'direct',
      channel: 'consumer_app',
      correlationId: newId(),
    },
  );

  await confirmMyAppointment(
    { tenantFor: (tid) => env.spaces.tenant(tid), projections: env.spaces.projections, ports, noteCrypto: testNoteCrypto(), now: () => CLOCK },
    {
      appointmentId: draft.appointment_id,
      consumerId,
      policyVersionAck: pv.policy_version_id,
      correlationId: newId(),
    },
  );

  const row = await tenant
    .selectFrom('scheduling_appointment')
    .select('frozen')
    .where('appointment_id', '=', uuidToBin(draft.appointment_id))
    .executeTakeFirstOrThrow();
  const frozen = typeof row.frozen === 'string' ? JSON.parse(row.frozen) : row.frozen;
  await tenant
    .updateTable('scheduling_appointment')
    .set({
      state: 'CONFIRMADO',
      frozen: JSON.stringify({ ...frozen, deposit_paid_cents: depositPaidCents.toString() }),
    })
    .where('appointment_id', '=', uuidToBin(draft.appointment_id))
    .execute();

  return { s, tenant, consumerId, appointmentId: draft.appointment_id };
}

describe('falta e cancelamento de série em negócio de saúde (010, D48, PEN-06)', () => {
  it('resolveBusinessHealth falha com 503 quando tenancy não está ligada', async () => {
    await expect(resolveBusinessHealth(undefined, newId(), newId())).rejects.toMatchObject({
      status: 503,
      code: 'platform.dependency_unavailable',
    });
  });

  it('policyNoShowConsumer retém apenas o sinal pago em saúde (sem multa percentual)', async () => {
    const { s, tenant, appointmentId } = await setupHealthAppointment(5000n);
    const consumer = policyNoShowConsumer(() => env.spaces, () => env.ports.tenancy);

    const res = await consumer.handle(null, {
      event_id: newId(),
      event_type: 'scheduling.appointment.no_show.v1',
      version: 1,
      tenant_id: s.tenantId,
      occurred_at: CLOCK.toISOString(),
      actor: { id: newId(), type: 'user' },
      correlation_id: newId(),
      data: { appointment_id: appointmentId, to_state: 'NO_SHOW' },
    });

    expect(res).toBe('applied');
    const fee = await tenant
      .selectFrom('scheduling_policy_fee')
      .select(['amount_cents', 'form', 'kind'])
      .where('appointment_id', '=', uuidToBin(appointmentId))
      .executeTakeFirstOrThrow();
    expect(fee.kind).toBe('no_show');
    expect(fee.form).toBe('retain_deposit');
    expect(BigInt(fee.amount_cents)).toBe(5000n);
  });

  it('policyNoShowConsumer falha para retry sem gravar inbox nem multa quando tenancy cai, e aplica ao voltar', async () => {
    const { s, tenant, appointmentId } = await setupHealthAppointment(5000n);
    const eventId = newId();
    const downTenancy = {
      ...env.ports.tenancy,
      async getBusinessesSummary() {
        throw new Error('tenancy down');
      },
    };
    const event = {
      event_id: eventId,
      event_type: 'scheduling.appointment.no_show.v1',
      version: 1 as const,
      tenant_id: s.tenantId,
      occurred_at: CLOCK.toISOString(),
      actor: { id: newId(), type: 'user' as const },
      correlation_id: newId(),
      data: { appointment_id: appointmentId, to_state: 'NO_SHOW' },
    };

    const failingConsumer = policyNoShowConsumer(() => env.spaces, () => downTenancy);
    await expect(failingConsumer.handle(null, event)).rejects.toMatchObject({
      status: 503,
      code: 'platform.dependency_unavailable',
    });

    expect(
      await tenant.selectFrom('scheduling_inbox').select('event_id').where('event_id', '=', eventId).executeTakeFirst(),
    ).toBeUndefined();
    expect(
      await tenant.selectFrom('scheduling_policy_fee').select('fee_id').where('appointment_id', '=', uuidToBin(appointmentId)).executeTakeFirst(),
    ).toBeUndefined();

    // Retentativa após retorno da tenancy aplica exatamente uma vez.
    const okConsumer = policyNoShowConsumer(() => env.spaces, () => env.ports.tenancy);
    expect(await okConsumer.handle(null, event)).toBe('applied');
    expect(
      BigInt(
        (
          await tenant
            .selectFrom('scheduling_policy_fee')
            .select('amount_cents')
            .where('appointment_id', '=', uuidToBin(appointmentId))
            .executeTakeFirstOrThrow()
        ).amount_cents,
      ),
    ).toBe(5000n);
  });

  it('cancelFeesCents em saúde soma apenas o sinal retido (sem multa percentual)', async () => {
    const { s, appointmentId } = await setupHealthAppointment(5000n);
    const total = await cancelFeesCents(s.deps, [uuidToBin(appointmentId)], CLOCK, s.tenantId);
    expect(total).toBe(5000n);
  });
});
