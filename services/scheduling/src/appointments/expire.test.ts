import { describe, expect, it, vi } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';

const getPolicyVersionById = vi.fn();
const transitionAppointment = vi.fn();
const releaseOccupancy = vi.fn();

vi.mock('../policy/versions.ts', () => ({
  getPolicyVersionById: (...args: unknown[]) => getPolicyVersionById(...args),
}));

vi.mock('./transition.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./transition.ts')>();
  return {
    ...actual,
    transitionAppointment: (...args: unknown[]) => transitionAppointment(...args),
  };
});

vi.mock('../occupancy/release.ts', () => ({
  releaseOccupancy: (...args: unknown[]) => releaseOccupancy(...args),
}));

vi.mock('../agenda/stream.ts', () => ({
  publishAgendaEvent: vi.fn(),
}));

import { expireAppointmentDrafts } from './expire.ts';

function makeFakeTenant(row: {
  appointment_id: Uint8Array;
  business_id: Uint8Array;
  branch_id: Uint8Array;
  consumer_id: Uint8Array;
  state: 'RASCUNHO' | 'PENDENTE_PAGAMENTO';
  origin: string;
  occupancy_id: Uint8Array | null;
  frozen: string;
  updated_at: Date;
}) {
  const selectChain = {
    leftJoin() { return selectChain; },
    select() { return selectChain; },
    selectAll() { return selectChain; },
    where() { return selectChain; },
    forUpdate() { return selectChain; },
    limit() { return selectChain; },
    execute: async () => [{ appointment_id: row.appointment_id }],
    executeTakeFirst: async () => row,
  };
  const db = {
    selectFrom: () => selectChain,
    transaction: () => ({
      execute: async <T>(fn: (trx: unknown) => Promise<T>) => fn(db),
    }),
  };
  return db;
}

describe('expireAppointmentDrafts policy timeout (REQ-POL-004)', () => {
  const baseTime = new Date('2026-08-10T12:00:00.000Z');
  const makeRow = (frozen: Record<string, string>) => ({
    appointment_id: uuidToBin(newId()),
    business_id: uuidToBin(newId()),
    branch_id: uuidToBin(newId()),
    consumer_id: uuidToBin(newId()),
    state: 'PENDENTE_PAGAMENTO' as const,
    origin: 'direct',
    occupancy_id: null,
    frozen: JSON.stringify(frozen),
    updated_at: baseTime,
  });

  it('expires at 6 min when frozen policy deposit_payment_minutes is 5', async () => {
    const pvId = newId();
    getPolicyVersionById.mockResolvedValueOnce({ deposit_payment_minutes: 5 });
    const row = makeRow({ policy_version_id: pvId });
    transitionAppointment.mockResolvedValueOnce({ eventType: 'scheduling.appointment.expired.v1', updatedRow: { ...row, state: 'EXPIRADO' } });

    const count = await expireAppointmentDrafts(
      { tenant: makeFakeTenant(row) as never, now: () => new Date(baseTime.getTime() + 6 * 60_000) },
      newId(),
    );
    expect(count).toBe(1);
    expect(getPolicyVersionById).toHaveBeenCalledWith(expect.anything(), pvId);
    expect(transitionAppointment).toHaveBeenCalledTimes(1);
  });

  it('does not expire at 20 min when frozen policy deposit_payment_minutes is 25, then expires at 26 min', async () => {
    const pvId = newId();
    const row = makeRow({ policy_version_id: pvId });

    transitionAppointment.mockClear();
    getPolicyVersionById.mockResolvedValueOnce({ deposit_payment_minutes: 25 });
    const early = await expireAppointmentDrafts(
      { tenant: makeFakeTenant(row) as never, now: () => new Date(baseTime.getTime() + 20 * 60_000) },
      newId(),
    );
    expect(early).toBe(0);
    expect(transitionAppointment).not.toHaveBeenCalled();

    getPolicyVersionById.mockResolvedValueOnce({ deposit_payment_minutes: 25 });
    transitionAppointment.mockResolvedValueOnce({ eventType: 'scheduling.appointment.expired.v1', updatedRow: { ...row, state: 'EXPIRADO' } });
    const late = await expireAppointmentDrafts(
      { tenant: makeFakeTenant(row) as never, now: () => new Date(baseTime.getTime() + 26 * 60_000) },
      newId(),
    );
    expect(late).toBe(1);
    expect(transitionAppointment).toHaveBeenCalledTimes(1);
  });

  it('falls back to 15 min when there is no policy_version_id in frozen', async () => {
    const row = makeRow({});
    transitionAppointment.mockClear();
    getPolicyVersionById.mockClear();

    const early = await expireAppointmentDrafts(
      { tenant: makeFakeTenant(row) as never, now: () => new Date(baseTime.getTime() + 10 * 60_000) },
      newId(),
    );
    expect(early).toBe(0);
    expect(getPolicyVersionById).not.toHaveBeenCalled();

    transitionAppointment.mockResolvedValueOnce({ eventType: 'scheduling.appointment.expired.v1', updatedRow: { ...row, state: 'EXPIRADO' } });
    const late = await expireAppointmentDrafts(
      { tenant: makeFakeTenant(row) as never, now: () => new Date(baseTime.getTime() + 16 * 60_000) },
      newId(),
    );
    expect(late).toBe(1);
  });
});
