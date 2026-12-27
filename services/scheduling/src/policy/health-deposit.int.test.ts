import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { cancelAppointment } from '../appointments/cancel.ts';
import { confirmMyAppointment } from '../appointments/confirm.ts';
import { createDraftAppointment } from '../appointments/create.ts';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { NOW, seed } from '../__tests__/series-seed.ts';
import { testNoteCrypto } from '../crypto.ts';
import { localPolicyPort } from './port.ts';
import { createPolicyVersion } from './versions.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const CLOCK = new Date('2026-08-03T12:00:00.000Z');
const START_ISO = '2026-08-03T15:00:00.000Z';

describe('sinal em saúde a partir da 005 tenancy (D48, REQ-POL-003)', () => {
  it('port.ts usa health_restrictions e health_deposit_cents da tenancy e retém o sinal de saúde no cancelamento tardio', async () => {
    const s = await seed(env, {});
    const tenant = s.deps.tenant;

    // Configura o negócio como saúde com sinal fixo de R$ 50,00 vindo da tenancy (005).
    const [biz] = env.state.businessesByTenant.get(s.tenantId)!;
    env.state.businessesByTenant.set(s.tenantId, [
      {
        ...biz!,
        health_restrictions: true,
        price_display: 'never',
        health_deposit_cents: '5000',
      } as typeof biz & { health_deposit_cents: string },
    ]);

    await createPolicyVersion(tenant, {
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
      lateCancelFeePct: 0,
      noShowFeePct: 0,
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

    const port = localPolicyPort({
      spaces: () => env.spaces,
      tenancy: () => env.ports.tenancy,
      policyOn: () => true,
      paymentsOn: () => true,
    });

    const policy = await port.getActivePolicyVersion!({
      tenantId: s.tenantId,
      businessId: s.businessId,
      branchId: s.branchId,
      itemKind: 'service',
      itemId: s.itemId,
      at: CLOCK,
      consumerId: newId(),
      priceCents: 20000n,
    });

    // Em saúde (D48), o sinal exigido vem do valor fixo da tenancy, não do percentual.
    expect(policy).toMatchObject({
      requires_payment: true,
      deposit_cents: 5000n,
    });

    // Cancelamento tardio após sinal pago retém exatamente o valor do sinal de saúde.
    const consumerId = newId();
    const ports = { ...env.ports, policy: port };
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
      { appointmentId: draft.appointment_id, consumerId, correlationId: newId() },
    );

    // Simula confirmação do pagamento do sinal de R$ 50,00 e aceite da política (coberto em PR #234).
    const row = await tenant
      .selectFrom('scheduling_appointment')
      .select('frozen')
      .where('appointment_id', '=', uuidToBin(draft.appointment_id))
      .executeTakeFirstOrThrow();
    const frozen = typeof row.frozen === 'string' ? JSON.parse(row.frozen) : row.frozen;
    await tenant
      .insertInto('scheduling_policy_acceptance')
      .values({
        appointment_id: uuidToBin(draft.appointment_id),
        policy_version_id: uuidToBin(policy!.policy_version_id),
        text_sha256: '0'.repeat(64),
        ip: '127.0.0.1',
        device: 'test',
        accepted_at: CLOCK,
        channel: 'consumer',
        staff_id: null,
      })
      .execute();
    await tenant
      .updateTable('scheduling_appointment')
      .set({ state: 'CONFIRMADO', frozen: JSON.stringify({ ...frozen, deposit_paid_cents: '5000' }) })
      .where('appointment_id', '=', uuidToBin(draft.appointment_id))
      .execute();

    await cancelAppointment(
      { tenantFor: (tid) => env.spaces.tenant(tid), projections: env.spaces.projections, ports, now: () => CLOCK },
      { appointmentId: draft.appointment_id, actorType: 'consumer', actorId: consumerId, tenantId: s.tenantId, correlationId: newId() },
    );

    const fee = await tenant
      .selectFrom('scheduling_policy_fee')
      .select(['amount_cents', 'form', 'kind'])
      .where('appointment_id', '=', uuidToBin(draft.appointment_id))
      .executeTakeFirstOrThrow();
    expect(BigInt(fee.amount_cents)).toBe(5000n);
    expect(fee.kind).toBe('late_cancel');
    expect(fee.form).toBe('retain_deposit');
  });

  it('falha com 503 sem calcular cobrança quando a consulta à tenancy falha ou não encontra o negócio', async () => {
    const s = await seed(env, {});
    const tenant = s.deps.tenant;

    await createPolicyVersion(tenant, {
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
      depositValue: 50n,
      depositPaymentMinutes: 15,
      requireDepositAfterNoShows: null,
      serviceDepositModes: [],
      exceptions: [],
      validFrom: new Date(NOW.getTime() - 86_400_000),
      now: new Date(NOW.getTime() - 86_400_000),
    });

    const failingTenancy = {
      ...env.ports.tenancy,
      async getBusinessesSummary() {
        throw new Error('tenancy down');
      },
    };
    const emptyTenancy = {
      ...env.ports.tenancy,
      async getBusinessesSummary() {
        return [];
      },
    };

    const portDown = localPolicyPort({
      spaces: () => env.spaces,
      tenancy: () => failingTenancy,
      policyOn: () => true,
      paymentsOn: () => true,
    });
    await expect(
      portDown.getActivePolicyVersion!({
        tenantId: s.tenantId,
        businessId: s.businessId,
        branchId: s.branchId,
        itemKind: 'service',
        itemId: s.itemId,
        at: CLOCK,
        consumerId: newId(),
        priceCents: 20000n,
      }),
    ).rejects.toMatchObject({ status: 503, code: 'platform.dependency_unavailable' });

    const portMissing = localPolicyPort({
      spaces: () => env.spaces,
      tenancy: () => emptyTenancy,
      policyOn: () => true,
      paymentsOn: () => true,
    });
    await expect(
      portMissing.getActivePolicyVersion!({
        tenantId: s.tenantId,
        businessId: s.businessId,
        branchId: s.branchId,
        itemKind: 'service',
        itemId: s.itemId,
        at: CLOCK,
        consumerId: newId(),
        priceCents: 20000n,
      }),
    ).rejects.toMatchObject({ status: 503, code: 'platform.dependency_unavailable' });
  });
});
