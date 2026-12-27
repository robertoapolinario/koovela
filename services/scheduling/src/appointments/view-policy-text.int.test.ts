import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { NOW, seed, type Seeded } from '../__tests__/series-seed.ts';
import { policyConsequence } from '../policy/consequence.ts';
import { createPolicyVersion } from '../policy/versions.ts';
import { materializeSeries } from '../series/materializer.ts';
import type { AppointmentRow } from './transition.ts';
import { buildAppointmentView, resolveDisplayMeta } from './view.ts';

// REQ-POL-011 e SC-003 (010): a política mostrada no agendamento é a mesma que calcula a multa.
let env: SchedulingEnv;
beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const DAY = 86_400_000;

function policy(s: Seeded, freeCancelHours: number, lateCancelFeePct: number, validFrom: Date) {
  return createPolicyVersion(s.deps.tenant, {
    tenantId: s.tenantId,
    businessId: s.businessId,
    authorId: newId(),
    authorProfile: 'owner',
    ip: '127.0.0.1',
    requestId: newId(),
    correlationId: newId(),
    freeCancelHours,
    freeRescheduleHours: 0,
    rescheduleLimit: null,
    lateCancelFeePct,
    noShowFeePct: 100,
    graceMinutes: 15,
    blockAppCancelOutsideWindow: false,
    feeForm: 'record_only',
    depositKind: 'percent',
    depositValue: 30n,
    depositPaymentMinutes: 15,
    requireDepositAfterNoShows: null,
    serviceDepositModes: [],
    exceptions: [],
    validFrom,
    now: validFrom,
  });
}

async function firstAppointment(s: Seeded): Promise<AppointmentRow> {
  await materializeSeries(s.deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });
  return (await s.deps.tenant.selectFrom('scheduling_appointment').selectAll().where('consumer_id', '=', uuidToBin(s.consumerId)).orderBy('start_at').executeTakeFirstOrThrow()) as AppointmentRow;
}

async function textOf(s: Seeded, row: AppointmentRow): Promise<string> {
  const meta = await resolveDisplayMeta({ ports: env.ports, projections: env.spaces.projections }, { tenantId: s.tenantId, row });
  return (await buildAppointmentView(s.deps.tenant, row, meta)).policy_consequences.text;
}

describe('texto da política no agendamento', () => {
  it('mostra a versão congelada, com a multa que será aplicada, mesmo depois de a política mudar', async () => {
    const s = await seed(env, {});
    const v1 = await policy(s, 48, 50, new Date(NOW.getTime() - 2 * DAY));
    const row = await firstAppointment(s);
    const frozen = { ...row, frozen: { policy_version_id: v1.policy_version_id } } as AppointmentRow;
    await policy(s, 2, 10, new Date(NOW.getTime() - DAY));

    const text = await textOf(s, frozen);
    expect(text).toBe(v1.display_text);
    expect(text).toContain('48h antes');
    expect(text).toContain('multa de 50%');

    const late = await policyConsequence(s.deps.tenant, frozen, new Date(new Date(row.start_at).getTime() - 3_600_000), 'cancel');
    expect(late?.consequence.fee_cents).toBe(BigInt(row.price_snapshot_cents) / 2n);
  });

  it('sem versão congelada, mostra a vigente; sem política no negócio, o texto padrão', async () => {
    const s = await seed(env, {});
    const row = { ...(await firstAppointment(s)), frozen: {} } as AppointmentRow;
    expect(await textOf(s, row)).toBe('Cancelamento gratuito até o horário agendado.');
    const v = await policy(s, 12, 30, new Date(NOW.getTime() - DAY));
    expect(await textOf(s, row)).toBe(v.display_text);
  });
});
