import { describe, expect, it, vi } from 'vitest';
import type { Envelope } from '@koovela/platform-outbox';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { PolicyVersionRecord } from './versions.ts';
import type { AppointmentRow } from '../appointments/transition.ts';
import { packageSessionFrozen } from '../appointments/package-sessions.ts';

const getPolicyVersionById = vi.fn();
const getActivePolicyVersionAt = vi.fn();
const getNoShowCounter = vi.fn();

vi.mock('./versions.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./versions.ts')>();
  return {
    ...actual,
    getPolicyVersionById: (...args: unknown[]) => getPolicyVersionById(...args),
    getActivePolicyVersionAt: (...args: unknown[]) => getActivePolicyVersionAt(...args),
  };
});

vi.mock('./counter.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./counter.ts')>();
  return {
    ...actual,
    getNoShowCounter: (...args: unknown[]) => getNoShowCounter(...args),
  };
});

import { domainModule } from '../index.ts';
import { policyNoShowConsumer, policyNoShowTopology } from './on-no-show.ts';
import { policyConsequence } from './consequence.ts';

function makePolicyVersion(overrides: Partial<PolicyVersionRecord> = {}): PolicyVersionRecord {
  const now = new Date('2026-08-01T12:00:00.000Z');
  return {
    policy_version_id: newId(),
    policy_id: newId(),
    number: 1,
    free_cancel_hours: 24,
    free_reschedule_hours: 24,
    reschedule_limit: 2,
    late_cancel_fee_pct: 50,
    no_show_fee_pct: 50,
    grace_minutes: 15,
    block_app_cancel_outside_window: false,
    fee_form: 'retain_deposit',
    deposit_kind: 'fixed',
    deposit_value: 3000,
    deposit_payment_minutes: 10,
    require_deposit_after_no_shows: null,
    display_text: 'Política de teste',
    display_text_sha256: 'abc',
    valid_from: now,
    status: 'active',
    author_id: newId(),
    created_at: now,
    service_deposit_modes: [],
    exceptions: [],
    ...overrides,
  };
}

function makeAppointmentRow(frozen: Record<string, string | null>): AppointmentRow {
  const now = new Date('2026-08-10T14:00:00.000Z');
  return {
    appointment_id: uuidToBin(newId()),
    business_id: uuidToBin(newId()),
    branch_id: uuidToBin(newId()),
    consumer_id: uuidToBin(newId()),
    subject_id: null,
    professional_id: uuidToBin(newId()),
    item_kind: 'service',
    item_id: uuidToBin(newId()),
    start_at: now,
    end_at: new Date(now.getTime() + 60 * 60_000),
    timezone: 'America/Sao_Paulo',
    state: 'NO_SHOW',
    origin_ref: null,
    origin: 'direct',
    channel: 'consumer_web',
    consumer_chose_professional: true,
    note: null,
    occupancy_id: null,
    rescheduled_from_id: null,
    price_snapshot_cents: 10000n,
    currency: 'BRL',
    gift_card_id: null,
    campaign_id: null,
    loyalty_redemption_id: null,
    final_amount_cents: 10000n,
    recorded_offline: false,
    frozen: JSON.stringify(frozen),
    created_at: now,
    updated_at: now,
  } as unknown as AppointmentRow;
}

describe('spec 010 regressions (policy consumers, bindings, deposit_paid_cents, D58)', () => {
  it('registers policyNoShowConsumer and policyBusinessCreatedConsumer in domainModule.consumers', () => {
    const queues = (domainModule.consumers ?? []).map((c) => c.topology.queue);
    expect(queues).toContain('scheduling.policy.no_show');
    expect(queues).toContain('scheduling.policy.business_created');
  });

  it('binds policyNoShowTopology to the real events published by spec 009', () => {
    expect(policyNoShowTopology.bindings).toEqual([
      'scheduling.appointment.no_show.v1',
      'scheduling.appointment.no_show_reverted.v1',
    ]);
    expect(policyNoShowTopology.bindings).not.toContain('scheduling.appointment.state_changed');
  });

  it('ignores non-no-show events in policyNoShowConsumer', async () => {
    const consumer = policyNoShowConsumer(() => {
      throw new Error('should not access tenant db');
    });
    const res = await consumer.handle(null, {
      event_id: newId(),
      event_type: 'scheduling.appointment.confirmed.v1',
      version: 1,
      tenant_id: newId(),
      occurred_at: new Date().toISOString(),
      actor: { type: 'system', id: newId() },
      correlation_id: newId(),
      data: { appointment_id: newId(), from_state: 'RASCUNHO', to_state: 'CONFIRMADO' },
    } as Envelope);
    expect(res).toBe('ignored');
  });

  it('uses deposit_paid_cents from frozen when evaluating retain_deposit policy consequence', async () => {
    const version = makePolicyVersion({ fee_form: 'retain_deposit', no_show_fee_pct: 50 });
    getPolicyVersionById.mockResolvedValueOnce(version);
    getNoShowCounter.mockResolvedValueOnce({ count_12m: 0, has_recent_90d: false });

    const appt = makeAppointmentRow({
      policy_version_id: version.policy_version_id,
      deposit_paid_cents: '3000',
    });

    const ev = await policyConsequence({} as never, appt, new Date('2026-08-10T14:30:00.000Z'), 'no_show');
    expect(ev?.consequence.fee_cents).toBe(3000n);
    expect(ev?.consequence.retained_cents).toBe(3000n);
    expect(ev?.consequence.refunded_cents).toBe(0n);
  });

  it('does not generate cash fee on no_show for package appointments (D58)', async () => {
    const version = makePolicyVersion({ fee_form: 'record_only', no_show_fee_pct: 100 });
    getPolicyVersionById.mockResolvedValueOnce(version);
    getNoShowCounter.mockResolvedValueOnce({ count_12m: 0, has_recent_90d: false });

    const appt = makeAppointmentRow({
      policy_version_id: version.policy_version_id,
      ...packageSessionFrozen(newId(), newId()),
    });

    const ev = await policyConsequence({} as never, appt, new Date('2026-08-10T14:30:00.000Z'), 'no_show');
    expect(ev?.consequence.fee_cents).toBe(0n);
  });
});
