import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { seed } from '../__tests__/series-seed.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { incrementNoShowCounter, getNoShowCounter } from './counter.ts';
import { openDispute } from './disputes.ts';
import { applyPolicyFee } from './fees.ts';

const ref = vi.hoisted(() => ({ spaces: undefined as SchedulingSpaces | undefined }));

vi.mock('../tenant-db.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../tenant-db.ts')>();
  return {
    ...actual,
    sharedSpaces: () => {
      if (!ref.spaces) throw new Error('SchedulingEnv spaces ainda não inicializado');
      return ref.spaces;
    },
  };
});

import { domainModule } from '../index.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
  ref.spaces = env.spaces;
});
afterAll(async () => {
  ref.spaces = undefined;
  await env?.stop();
});

describe('autoAcceptExpiredDisputesJob em domainModule.jobs (010, T033, REQ-POL-032)', () => {
  it('executa job.run(...) de domainModule.jobs no MySQL real e aceita automaticamente apenas contestações vencidas (idempotente)', async () => {
    const job = domainModule.jobs?.find((j) => j.name === 'auto-accept-expired-disputes');
    expect(job).toBeDefined();

    const s = await seed(env, {});
    const tenant = s.deps.tenant;
    const now = new Date();
    const expiredAt = new Date(now.getTime() - 10 * 86_400_000);
    const futureOpenedAt = new Date(now.getTime() - 86_400_000);

    const expiredApptId = newId();
    const freshApptId = newId();
    for (const apptId of [expiredApptId, freshApptId]) {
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
          state: 'NO_SHOW',
          start_at: now,
          end_at: new Date(now.getTime() + 1_800_000),
          timezone: 'America/Sao_Paulo',
          origin: 'direct',
          channel: 'consumer_app',
          consumer_chose_professional: true,
          rescheduled_from_id: null,
          frozen: JSON.stringify({}),
          price_snapshot_cents: 10000n,
          final_amount_cents: null,
          currency: 'BRL',
          recorded_offline: false,
          note: null,
          created_by: uuidToBin(s.consumerId),
          created_at: expiredAt,
          updated_at: expiredAt,
        })
        .execute();
    }

    await tenant.transaction().execute(async (trx) => {
      await incrementNoShowCounter(trx, s.businessId, s.consumerId, now);
      await applyPolicyFee(trx, {
        tenantId: s.tenantId,
        appointmentId: expiredApptId,
        businessId: s.businessId,
        branchId: s.branchId,
        consumerId: s.consumerId,
        kind: 'no_show',
        amountCents: 5000n,
        form: 'record_only',
        actorId: s.businessId,
        correlationId: newId(),
      });
    });

    const expiredDispute = await openDispute(tenant, {
      tenantId: s.tenantId,
      appointmentId: expiredApptId,
      consumerId: s.consumerId,
      kind: 'fee',
      text: 'Contestação vencida',
      correlationId: newId(),
      now: expiredAt,
    });
    const freshDispute = await openDispute(tenant, {
      tenantId: s.tenantId,
      appointmentId: freshApptId,
      consumerId: s.consumerId,
      kind: 'not_served',
      text: 'Contestação dentro do prazo',
      correlationId: newId(),
      now: futureOpenedAt,
    });

    expect((await getNoShowCounter(tenant, s.businessId, s.consumerId, now)).count_12m).toBe(1);

    // Executa diretamente o job registrado em domainModule.jobs sobre o banco real (descobre o tenant via information_schema).
    expect(await job!.run(env.spaces.platform)).toBe(1);
    // Segunda execução é idempotente.
    expect(await job!.run(env.spaces.platform)).toBe(0);

    const d1 = await tenant
      .selectFrom('scheduling_policy_dispute')
      .select(['state', 'response'])
      .where('dispute_id', '=', uuidToBin(expiredDispute.dispute_id))
      .executeTakeFirstOrThrow();
    expect(d1.state).toBe('auto_accepted');
    expect(d1.response).toBe('Aceite automático por prazo (7 dias)');

    const d2 = await tenant
      .selectFrom('scheduling_policy_dispute')
      .select('state')
      .where('dispute_id', '=', uuidToBin(freshDispute.dispute_id))
      .executeTakeFirstOrThrow();
    expect(d2.state).toBe('open');

    const fee = await tenant
      .selectFrom('scheduling_policy_fee')
      .select('state')
      .where('appointment_id', '=', uuidToBin(expiredApptId))
      .executeTakeFirstOrThrow();
    expect(fee.state).toBe('reverted');

    expect((await getNoShowCounter(tenant, s.businessId, s.consumerId, now)).count_12m).toBe(0);
  });
});
