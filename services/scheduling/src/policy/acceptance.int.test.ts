import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { cancelAppointment } from '../appointments/cancel.ts';
import { confirmMyAppointment } from '../appointments/confirm.ts';
import { createDraftAppointment } from '../appointments/create.ts';
import { ownerCaller, startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { seed } from '../__tests__/series-seed.ts';
import { testNoteCrypto } from '../crypto.ts';
import { createManualAppointment } from '../manual/manual.ts';
import { localPolicyPort } from './port.ts';
import { createPolicyVersion } from './versions.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const NOW = new Date('2026-08-03T12:00:00.000Z');
const START_ISO = '2026-08-03T15:00:00.000Z'; // 3h ahead (inside 24h late-cancel window)

async function setupWorld() {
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
    rescheduleLimit: 2,
    lateCancelFeePct: 50,
    noShowFeePct: 50,
    graceMinutes: 15,
    blockAppCancelOutsideWindow: false,
    feeForm: 'retain_deposit_and_charge_card',
    depositKind: 'percent',
    depositValue: 0n,
    depositPaymentMinutes: 15,
    requireDepositAfterNoShows: null,
    serviceDepositModes: [],
    exceptions: [],
    validFrom: new Date(NOW.getTime() - 86_400_000),
    now: new Date(NOW.getTime() - 86_400_000),
  });

  const ports = {
    ...env.ports,
    policy: localPolicyPort({
      spaces: () => env.spaces,
      policyOn: () => true,
      paymentsOn: () => true,
    }),
  };
  const world = {
    tenantId: s.tenantId,
    businessId: s.businessId,
    branchId: s.branchId,
    serviceId: s.itemId,
    professionalId: s.proId,
    slug: `slug-${s.tenantId.slice(0, 8)}`,
  };
  return { world, tenant, pv, ports };
}

describe('aceite da política (spec 010, T017/T020)', () => {
  it('confirmação pelo consumidor grava aceite (versão, hash, IP, aparelho, hora) e mantém a forma da multa no cancelamento tardio', async () => {
    const { world, tenant, pv, ports } = await setupWorld();
    const consumerId = newId();

    const draft = await createDraftAppointment(
      {
        tenant,
        projections: env.spaces.projections,
        ports,
        getRedis: async () => env.redis,
        now: () => NOW,
      },
      {
        tenantId: world.tenantId,
        slug: world.slug,
        consumerId,
        branchId: world.branchId,
        itemKind: 'service',
        itemId: world.serviceId,
        professionalId: world.professionalId,
        startIso: START_ISO,
        src: 'direct',
        channel: 'consumer_app',
        correlationId: newId(),
      },
    );

    await confirmMyAppointment(
      {
        tenantFor: (tid) => env.spaces.tenant(tid),
        projections: env.spaces.projections,
        ports,
        noteCrypto: testNoteCrypto(),
        now: () => NOW,
      },
      {
        appointmentId: draft.appointment_id,
        consumerId,
        policyVersionAck: pv.policy_version_id,
        ip: '203.0.113.10',
        device: 'KoovelaApp/1.0 iOS',
        correlationId: newId(),
      },
    );

    const acc = await tenant
      .selectFrom('scheduling_policy_acceptance')
      .selectAll()
      .where('appointment_id', '=', uuidToBin(draft.appointment_id))
      .executeTakeFirst();

    expect(acc).toBeDefined();
    expect(binToUuid(acc!.policy_version_id)).toBe(pv.policy_version_id);
    expect(acc!.text_sha256).toBe(pv.display_text_sha256);
    expect(acc!.ip).toBe('203.0.113.10');
    expect(acc!.device).toBe('KoovelaApp/1.0 iOS');
    expect(acc!.channel).toBe('consumer');
    expect(acc!.staff_id).toBeNull();
    expect(new Date(acc!.accepted_at).toISOString()).toBe(NOW.toISOString());

    const acceptedEvents = await tenant
      .selectFrom('scheduling_outbox')
      .select('event_type')
      .where('event_type', '=', 'scheduling.policy.accepted.v1')
      .execute();
    expect(acceptedEvents).toHaveLength(1);

    await cancelAppointment(
      {
        tenantFor: (tid) => env.spaces.tenant(tid),
        projections: env.spaces.projections,
        ports,
        now: () => NOW,
      },
      {
        appointmentId: draft.appointment_id,
        actorType: 'consumer',
        actorId: consumerId,
        tenantId: world.tenantId,
        correlationId: newId(),
      },
    );

    const fee = await tenant
      .selectFrom('scheduling_policy_fee')
      .select(['form', 'amount_cents', 'kind'])
      .where('appointment_id', '=', uuidToBin(draft.appointment_id))
      .executeTakeFirstOrThrow();

    expect(fee.kind).toBe('late_cancel');
    expect(fee.form).toBe('retain_deposit_and_charge_card');
  });

  it('confirmação pelo consumidor sem policy_version_ack confirma sem gravar aceite e multa cai para record_only', async () => {
    const { world, tenant, ports } = await setupWorld();
    const consumerId = newId();

    const draft = await createDraftAppointment(
      {
        tenant,
        projections: env.spaces.projections,
        ports,
        getRedis: async () => env.redis,
        now: () => NOW,
      },
      {
        tenantId: world.tenantId,
        slug: world.slug,
        consumerId,
        branchId: world.branchId,
        itemKind: 'service',
        itemId: world.serviceId,
        professionalId: world.professionalId,
        startIso: START_ISO,
        src: 'direct',
        channel: 'consumer_app',
        correlationId: newId(),
      },
    );

    const confirmed = await confirmMyAppointment(
      {
        tenantFor: (tid) => env.spaces.tenant(tid),
        projections: env.spaces.projections,
        ports,
        noteCrypto: testNoteCrypto(),
        now: () => NOW,
      },
      {
        appointmentId: draft.appointment_id,
        consumerId,
        ip: '203.0.113.11',
        device: 'KoovelaApp/1.0 iOS',
        correlationId: newId(),
      },
    );

    expect(confirmed.state).toBe('CONFIRMADO');

    const acc = await tenant
      .selectFrom('scheduling_policy_acceptance')
      .select('appointment_id')
      .where('appointment_id', '=', uuidToBin(draft.appointment_id))
      .executeTakeFirst();
    expect(acc).toBeUndefined();

    await cancelAppointment(
      {
        tenantFor: (tid) => env.spaces.tenant(tid),
        projections: env.spaces.projections,
        ports,
        now: () => NOW,
      },
      {
        appointmentId: draft.appointment_id,
        actorType: 'consumer',
        actorId: consumerId,
        tenantId: world.tenantId,
        correlationId: newId(),
      },
    );

    const fee = await tenant
      .selectFrom('scheduling_policy_fee')
      .select(['form', 'kind'])
      .where('appointment_id', '=', uuidToBin(draft.appointment_id))
      .executeTakeFirstOrThrow();

    expect(fee.kind).toBe('late_cancel');
    expect(fee.form).toBe('record_only');
  });

  it('agendamento manual com "informei a política" grava aceite staff_informed com staff_id e mantém a multa; sem marcar, rebaixa a record_only', async () => {
    const { world, tenant, pv, ports } = await setupWorld();
    const caller = ownerCaller(world.tenantId);
    const informedConsumer = newId();
    const uninformedConsumer = newId();

    const informed = await createManualAppointment(
      {
        tenant,
        projections: env.spaces.projections,
        ports,
        noteCrypto: testNoteCrypto(),
        getRedis: async () => env.redis,
        now: () => NOW,
      },
      {
        tenantId: world.tenantId,
        caller,
        branchId: world.branchId,
        itemKind: 'service',
        itemId: world.serviceId,
        professionalId: world.professionalId,
        startIso: START_ISO,
        consumerId: informedConsumer,
        policyInformed: true,
        ip: '198.51.100.7',
        device: 'TenantWeb/1.0',
        correlationId: newId(),
      },
    );

    const acc = await tenant
      .selectFrom('scheduling_policy_acceptance')
      .selectAll()
      .where('appointment_id', '=', uuidToBin(informed.appointment_id))
      .executeTakeFirst();

    expect(acc).toBeDefined();
    expect(binToUuid(acc!.policy_version_id)).toBe(pv.policy_version_id);
    expect(acc!.text_sha256).toBe(pv.display_text_sha256);
    expect(acc!.channel).toBe('staff_informed');
    expect(acc!.staff_id ? binToUuid(acc!.staff_id) : null).toBe(caller.accountId);
    expect(acc!.ip).toBe('198.51.100.7');
    expect(acc!.device).toBe('TenantWeb/1.0');

    await cancelAppointment(
      {
        tenantFor: (tid) => env.spaces.tenant(tid),
        projections: env.spaces.projections,
        ports,
        now: () => NOW,
      },
      {
        appointmentId: informed.appointment_id,
        actorType: 'consumer',
        actorId: informedConsumer,
        tenantId: world.tenantId,
        correlationId: newId(),
      },
    );

    const informedFee = await tenant
      .selectFrom('scheduling_policy_fee')
      .select(['form'])
      .where('appointment_id', '=', uuidToBin(informed.appointment_id))
      .executeTakeFirstOrThrow();
    expect(informedFee.form).toBe('retain_deposit_and_charge_card');

    // Sem "informei a política": não grava aceite e multa cai para record_only.
    const uninformed = await createManualAppointment(
      {
        tenant,
        projections: env.spaces.projections,
        ports,
        noteCrypto: testNoteCrypto(),
        getRedis: async () => env.redis,
        now: () => NOW,
      },
      {
        tenantId: world.tenantId,
        caller,
        branchId: world.branchId,
        itemKind: 'service',
        itemId: world.serviceId,
        professionalId: world.professionalId,
        startIso: '2026-08-03T16:00:00.000Z',
        consumerId: uninformedConsumer,
        correlationId: newId(),
      },
    );

    const missingAcc = await tenant
      .selectFrom('scheduling_policy_acceptance')
      .select('appointment_id')
      .where('appointment_id', '=', uuidToBin(uninformed.appointment_id))
      .executeTakeFirst();
    expect(missingAcc).toBeUndefined();

    await cancelAppointment(
      {
        tenantFor: (tid) => env.spaces.tenant(tid),
        projections: env.spaces.projections,
        ports,
        now: () => NOW,
      },
      {
        appointmentId: uninformed.appointment_id,
        actorType: 'consumer',
        actorId: uninformedConsumer,
        tenantId: world.tenantId,
        correlationId: newId(),
      },
    );

    const uninformedFee = await tenant
      .selectFrom('scheduling_policy_fee')
      .select(['form'])
      .where('appointment_id', '=', uuidToBin(uninformed.appointment_id))
      .executeTakeFirstOrThrow();
    expect(uninformedFee.form).toBe('record_only');
  });
});
