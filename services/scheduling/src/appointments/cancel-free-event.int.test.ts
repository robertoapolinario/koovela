import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { cancelAppointment } from './cancel.ts';
import { confirmMyAppointment } from './confirm.ts';
import { createDraftAppointment } from './create.ts';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { seed } from '../__tests__/series-seed.ts';
import { testNoteCrypto } from '../crypto.ts';
import { localPolicyPort } from '../policy/port.ts';
import { createPolicyVersion } from '../policy/versions.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const FREE_NOW = new Date('2026-08-01T12:00:00.000Z'); // > 24h antes de 2026-08-03T15:00Z
const LATE_NOW = new Date('2026-08-03T12:00:00.000Z'); // 3h antes de 2026-08-03T15:00Z
const START_ISO = '2026-08-03T15:00:00.000Z';

async function setupConfirmed(opts: { isHealth?: boolean; healthDepositCents?: bigint } = {}) {
  const s = await seed(env, {});
  const tenant = s.deps.tenant;
  const [biz] = env.state.businessesByTenant.get(s.tenantId)!;
  env.state.businessesByTenant.set(s.tenantId, [
    {
      ...biz!,
      health_restrictions: Boolean(opts.isHealth),
      price_display: opts.isHealth ? 'never' : 'public',
      ...(opts.isHealth && opts.healthDepositCents !== undefined
        ? { health_deposit_cents: opts.healthDepositCents.toString() }
        : {}),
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
    lateCancelFeePct: opts.isHealth ? 0 : 50,
    noShowFeePct: opts.isHealth ? 0 : 50,
    graceMinutes: 15,
    blockAppCancelOutsideWindow: false,
    feeForm: opts.isHealth ? 'retain_deposit' : 'retain_deposit_and_charge_card',
    depositKind: 'percent',
    depositValue: 0n,
    depositPaymentMinutes: 15,
    requireDepositAfterNoShows: null,
    serviceDepositModes: [],
    exceptions: [],
    validFrom: new Date('2026-07-01T00:00:00.000Z'),
    now: new Date('2026-07-01T00:00:00.000Z'),
    isHealth: Boolean(opts.isHealth),
    healthDepositCents: opts.healthDepositCents ?? null,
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
    { tenant, projections: env.spaces.projections, ports, getRedis: async () => env.redis, now: () => FREE_NOW },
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
    { tenantFor: (tid) => env.spaces.tenant(tid), projections: env.spaces.projections, ports, noteCrypto: testNoteCrypto(), now: () => FREE_NOW },
    {
      appointmentId: draft.appointment_id,
      consumerId,
      policyVersionAck: pv.policy_version_id,
      correlationId: newId(),
    },
  );

  if (opts.isHealth && opts.healthDepositCents !== undefined) {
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
        frozen: JSON.stringify({ ...frozen, deposit_paid_cents: opts.healthDepositCents.toString() }),
      })
      .where('appointment_id', '=', uuidToBin(draft.appointment_id))
      .execute();
  }

  return { s, tenant, ports, consumerId, appointmentId: draft.appointment_id };
}

async function readCancelEventData(tenant: SchedulingEnv['spaces'] extends { tenant: (id: string) => infer T } ? T : never, appointmentId: string) {
  const rows = await tenant
    .selectFrom('scheduling_outbox')
    .select(['event_type', 'payload'])
    .where('event_type', '=', 'scheduling.appointment.cancelled_by_consumer.v1')
    .orderBy('created_at', 'desc')
    .execute();
  for (const r of rows) {
    const parsed = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload;
    if (parsed?.data?.appointment_id === appointmentId) {
      return parsed.data as Record<string, unknown>;
    }
  }
  throw new Error(`Evento cancelled_by_consumer não encontrado para ${appointmentId}`);
}

describe('evento cancelled_by_consumer publica free_cancel conforme política congelada (010)', () => {
  it('dentro do prazo gratuito: publica free_cancel: true e não grava multa', async () => {
    const { s, tenant, ports, consumerId, appointmentId } = await setupConfirmed();

    await cancelAppointment(
      { tenantFor: (tid) => env.spaces.tenant(tid), projections: env.spaces.projections, ports, now: () => FREE_NOW },
      { appointmentId, actorType: 'consumer', actorId: consumerId, tenantId: s.tenantId, correlationId: newId() },
    );

    const data = await readCancelEventData(tenant, appointmentId);
    expect(data.free_cancel).toBe(true);

    const fee = await tenant
      .selectFrom('scheduling_policy_fee')
      .select('fee_id')
      .where('appointment_id', '=', uuidToBin(appointmentId))
      .executeTakeFirst();
    expect(fee).toBeUndefined();
  });

  it('fora do prazo gratuito: publica free_cancel: false e grava multa late_cancel', async () => {
    const { s, tenant, ports, consumerId, appointmentId } = await setupConfirmed();

    await cancelAppointment(
      { tenantFor: (tid) => env.spaces.tenant(tid), projections: env.spaces.projections, ports, now: () => LATE_NOW },
      { appointmentId, actorType: 'consumer', actorId: consumerId, tenantId: s.tenantId, correlationId: newId() },
    );

    const data = await readCancelEventData(tenant, appointmentId);
    expect(data.free_cancel).toBe(false);

    const fee = await tenant
      .selectFrom('scheduling_policy_fee')
      .select(['kind'])
      .where('appointment_id', '=', uuidToBin(appointmentId))
      .executeTakeFirstOrThrow();
    expect(fee.kind).toBe('late_cancel');
  });

  it('negócio de saúde: dentro do prazo publica free_cancel: true; fora do prazo publica free_cancel: false e retém só o sinal pago', async () => {
    const freeCase = await setupConfirmed({ isHealth: true, healthDepositCents: 5000n });
    await cancelAppointment(
      { tenantFor: (tid) => env.spaces.tenant(tid), projections: env.spaces.projections, ports: freeCase.ports, now: () => FREE_NOW },
      { appointmentId: freeCase.appointmentId, actorType: 'consumer', actorId: freeCase.consumerId, tenantId: freeCase.s.tenantId, correlationId: newId() },
    );
    expect((await readCancelEventData(freeCase.tenant, freeCase.appointmentId)).free_cancel).toBe(true);

    const lateCase = await setupConfirmed({ isHealth: true, healthDepositCents: 5000n });
    await cancelAppointment(
      { tenantFor: (tid) => env.spaces.tenant(tid), projections: env.spaces.projections, ports: lateCase.ports, now: () => LATE_NOW },
      { appointmentId: lateCase.appointmentId, actorType: 'consumer', actorId: lateCase.consumerId, tenantId: lateCase.s.tenantId, correlationId: newId() },
    );
    expect((await readCancelEventData(lateCase.tenant, lateCase.appointmentId)).free_cancel).toBe(false);

    const fee = await lateCase.tenant
      .selectFrom('scheduling_policy_fee')
      .select(['amount_cents', 'kind', 'form'])
      .where('appointment_id', '=', uuidToBin(lateCase.appointmentId))
      .executeTakeFirstOrThrow();
    expect(fee.kind).toBe('late_cancel');
    expect(fee.form).toBe('retain_deposit');
    expect(BigInt(fee.amount_cents)).toBe(5000n);
  });
});
