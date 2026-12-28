import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '@koovela/platform-errors';
import { newId, type Envelope } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { ownerCaller, startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { NOW, seed as seedWith, type Seeded } from '../__tests__/series-seed.ts';
import { cancelAppointment } from '../appointments/cancel.ts';
import { packageSessionOf } from '../appointments/package-sessions.ts';
import { parseFrozen } from '../appointments/transition.ts';
import type { BalanceOp, SchedulingPorts } from '../clients/index.ts';
import { testNoteCrypto } from '../crypto.ts';
import { createManualAppointment } from '../manual/manual.ts';
import { policyNoShowConsumer } from '../policy/on-no-show.ts';
import { createPolicyVersion } from '../policy/versions.ts';
import { changeSeriesPayment } from './change-payment.ts';
import { createSeries } from './create.ts';
import { pauseSeries } from './lifecycle.ts';
import { materializeSeries, type MaterializerDeps } from './materializer.ts';
import type { PaymentChoice } from './payment.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

interface Account {
  readonly id: string;
  readonly consumerId: string;
  readonly branchId: string;
  available: number;
}

/** Livro de sessões falso com as regras da 012: dono, filial, saldo e idempotência por conta, operação e reserva. */
function ledger(...accounts: Account[]) {
  const done = new Set<string>();
  const open = new Set<string>();
  let consentCard: string | null = null;
  let reserved = 0;
  let hook: ((reservationId: string) => Promise<void>) | null = null;
  const payments = {
    async balanceOperation(i: { accountId: string; op: BalanceOp; appointmentId: string; consumerId: string; branchId?: string }) {
      const acc = accounts.find((a) => a.id === i.accountId);
      if (!acc || acc.consumerId !== i.consumerId) throw new AppError('payments.balance_not_found', 404);
      if (acc.branchId !== i.branchId) throw new AppError('payments.balance_wrong_branch', 409);
      const key = `${i.accountId}:${i.op}:${i.appointmentId}`;
      if (!done.has(key)) {
        if (i.op === 'reserve') {
          if (acc.available < 1) throw new AppError('payments.insufficient_balance', 409);
          acc.available -= 1;
          open.add(i.appointmentId);
          reserved += 1;
          const h = hook;
          hook = null;
          await h?.(i.appointmentId);
        } else {
          if (!open.delete(i.appointmentId)) throw new AppError('payments.balance_not_reserved', 409);
          if (i.op === 'release') acc.available += 1;
        }
        done.add(key);
      }
      return { account_id: acc.id, available: acc.available };
    },
    async getRecurringConsent() {
      return consentCard ? { saved_card_id: consentCard } : null;
    },
  } as unknown as NonNullable<SchedulingPorts['payments']>;
  return { payments, open, reserved: () => reserved, afterFirstReserve: (h: (reservationId: string) => Promise<void>) => (hook = h), consent: (card: string) => (consentCard = card) };
}

const account = (s: Seeded, available: number, patch: Partial<Account> = {}): Account => ({ id: newId(), consumerId: s.consumerId, branchId: s.branchId, available, ...patch });
const withLedger = (s: Seeded, l: ReturnType<typeof ledger>, now = NOW): MaterializerDeps => ({ ...s.deps, ports: { ...env.ports, payments: l.payments }, now: () => now });
const run = (s: Seeded, deps: MaterializerDeps) => materializeSeries(deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });
const series = (s: Seeded, seriesId = s.seriesId) =>
  s.deps.tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', uuidToBin(seriesId)).executeTakeFirstOrThrow();
const setSeries = (s: Seeded, patch: Record<string, unknown>) =>
  s.deps.tenant.updateTable('scheduling_series').set(patch as never).where('series_id', '=', uuidToBin(s.seriesId)).execute();
const usePackage = (s: Seeded, acc: Account) => setSeries(s, { payment_mode: 'package', package_account_id: uuidToBin(acc.id) });
const change = (s: Seeded, deps: MaterializerDeps, choice: PaymentChoice) =>
  changeSeriesPayment(deps, { ...choice, tenantId: s.tenantId, seriesId: s.seriesId, actor: { kind: 'consumer', consumerId: s.consumerId }, correlationId: newId() });

/** Vezes futuras com a sessão guardada no agendamento. */
async function future(s: Seeded, seriesId = s.seriesId) {
  const rows = await s.deps.tenant
    .selectFrom('scheduling_series_occurrence as o')
    .innerJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['o.sequence', 'o.appointment_id', 'a.state', 'a.frozen'])
    .where('o.series_id', '=', uuidToBin(seriesId))
    .where('o.sequence', '>', 1)
    .orderBy('o.sequence')
    .execute();
  return rows.map((r) => ({ sequence: r.sequence, state: r.state, appointmentId: binToUuid(r.appointment_id!), session: packageSessionOf(parseFrozen(r.frozen)) }));
}
const sessionIds = (rows: Awaited<ReturnType<typeof future>>) => rows.flatMap((r) => (r.session ? [r.session.reservationId] : [])).sort();

const events = async (s: Seeded, type: string) =>
  (await s.deps.tenant.selectFrom('scheduling_outbox').select(['event_type', 'payload']).execute())
    .filter((r) => r.event_type === type)
    .map((r) => ((typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { data: Record<string, unknown> }).data);
const fees = (s: Seeded) => s.deps.tenant.selectFrom('scheduling_policy_fee').selectAll().execute();

/** Multa de 50% nas duas faltas, grátis até 24 h antes. */
const policy = (s: Seeded) =>
  createPolicyVersion(s.deps.tenant, {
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
    lateCancelFeePct: 50,
    noShowFeePct: 50,
    graceMinutes: 15,
    blockAppCancelOutsideWindow: false,
    feeForm: 'record_only',
    depositKind: 'percent',
    depositValue: 30n,
    depositPaymentMinutes: 15,
    requireDepositAfterNoShows: null,
    serviceDepositModes: [],
    exceptions: [],
    validFrom: new Date(NOW.getTime() - 86_400_000),
    now: new Date(NOW.getTime() - 86_400_000),
  });

/** Vezes semanais às 13:00 UTC: 2ª = 03/08, 3ª = 10/08, 4ª = 17/08, 5ª = 24/08 (NOW = 01/08). */
describe('série com pacote: uma sessão por vez (T043; REQ-SER-004/044)', () => {
  it('cada vez criada reserva a sua sessão, uma vez só', async () => {
    const s = await seedWith(env, {});
    const acc = account(s, 6);
    const l = ledger(acc);
    await usePackage(s, acc);
    await run(s, withLedger(s, l));
    await run(s, withLedger(s, l));

    const rows = await future(s);
    expect(rows).toHaveLength(4);
    expect(new Set(sessionIds(rows)).size).toBe(4);
    expect(sessionIds(rows)).toEqual([...l.open].sort());
    expect(acc.available).toBe(2);
  });

  it('pacote esgotado: cria só as vezes cobertas e a série passa a esperar pagamento', async () => {
    const s = await seedWith(env, {});
    const acc = account(s, 2);
    await usePackage(s, acc);
    await run(s, withLedger(s, ledger(acc)));

    expect((await future(s)).map((r) => r.sequence)).toEqual([2, 3]);
    expect((await series(s)).state).toBe('awaiting_payment');
    expect(await events(s, 'scheduling.series.awaiting_payment.v1')).toHaveLength(1);
  });

  it('horário ocupado não gasta sessão, e falha ao gravar a vez devolve a que já estava reservada', async () => {
    const s = await seedWith(env, { excludeWork: ['2026-08-10'] });
    const acc = account(s, 6);
    const l = ledger(acc);
    await usePackage(s, acc);
    // Depois da reserva, a gravação da vez falha: outra série já usa o mesmo id de agendamento (chave única).
    const other = await seedWith(env, { sameAs: s });
    l.afterFirstReserve(async (reservationId) => {
      await s.deps.tenant
        .updateTable('scheduling_series_occurrence')
        .set({ appointment_id: uuidToBin(reservationId) })
        .where('series_id', '=', uuidToBin(other.seriesId))
        .execute();
    });
    await expect(run(s, withLedger(s, l))).rejects.toThrow(/Duplicate entry/);
    expect(l.open.size).toBe(0);
    await run(s, withLedger(s, l));

    const rows = await future(s);
    expect(l.reserved()).toBe(rows.length + 1);
    expect(sessionIds(rows)).toEqual([...l.open].sort());
    expect(acc.available).toBe(6 - rows.length);
  });

  it('criar a série com pacote vazio, de outra pessoa ou de outra filial é recusado e nada fica gravado', async () => {
    const s = await seedWith(env, {});
    const { appointment_id: origin } = await createManualAppointment(
      { tenant: s.deps.tenant, projections: s.deps.projections, ports: env.ports, noteCrypto: testNoteCrypto(), getRedis: s.deps.getRedis!, now: () => NOW },
      {
        tenantId: s.tenantId,
        caller: ownerCaller(s.tenantId),
        branchId: s.branchId,
        itemKind: 'service',
        itemId: s.itemId,
        professionalId: s.proId,
        startIso: '2026-08-04T15:00:00.000Z',
        consumerId: s.consumerId,
        exceedFutureLimit: true,
        correlationId: newId(),
      },
    );

    const create = (acc: Account, l: ReturnType<typeof ledger>) =>
      createSeries(withLedger(s, l), {
        tenantId: s.tenantId,
        appointmentId: origin,
        creator: { kind: 'consumer', consumerId: s.consumerId },
        rule: { frequency: 'weekly', ends: 'never', payment_mode: 'package', package_account_id: acc.id },
        correlationId: newId(),
      });
    const count = async () => (await s.deps.tenant.selectFrom('scheduling_series').select('series_id').execute()).length;
    for (const [acc, code] of [
      [account(s, 0), 'payments.insufficient_balance'],
      [account(s, 5, { consumerId: newId() }), 'payments.balance_not_found'],
      [account(s, 5, { branchId: newId() }), 'payments.balance_wrong_branch'],
    ] as const) {
      await expect(create(acc, ledger(acc))).rejects.toMatchObject({ code });
    }
    expect(await count()).toBe(1);

    const good = account(s, 5);
    const l = ledger(good);
    const created = await create(good, l);
    expect(created.state).toBe('active');
    const rows = await future(s, created.series_id);
    expect(rows.length).toBeGreaterThan(0);
    expect(sessionIds(rows)).toEqual([...l.open].sort());
  });
});

describe('trocar a forma de pagamento (T043; REQ-SER-003/044)', () => {
  it('série esperando pagamento volta com outro pacote e completa as 4 futuras; as já cobertas ficam no pacote antigo', async () => {
    const s = await seedWith(env, {});
    const old = account(s, 2);
    const fresh = account(s, 5);
    const l = ledger(old, fresh);
    await usePackage(s, old);
    await run(s, withLedger(s, l));

    const view = await change(s, withLedger(s, l), { payment_mode: 'package', package_account_id: fresh.id });
    expect(view.state).toBe('active');
    const rows = await future(s);
    expect(rows.map((r) => r.session?.accountId)).toEqual([old.id, old.id, fresh.id, fresh.id]);
    expect(fresh.available).toBe(3);
    expect(sessionIds(rows)).toEqual([...l.open].sort());
    expect(await events(s, 'scheduling.series.resumed.v1')).toHaveLength(1);
  });

  it('de "no local" para pacote, as vezes futuras já criadas passam a ter sessão; se faltar, a série espera', async () => {
    const s = await seedWith(env, {});
    const acc = account(s, 3);
    const l = ledger(acc);
    await run(s, withLedger(s, l));
    expect(sessionIds(await future(s))).toHaveLength(0);

    const view = await change(s, withLedger(s, l), { payment_mode: 'package', package_account_id: acc.id });
    const rows = await future(s);
    expect(rows.map((r) => r.session !== null)).toEqual([true, true, true, false]);
    expect(sessionIds(rows)).toEqual([...l.open].sort());
    expect(view.state).toBe('awaiting_payment');
  });

  it('pacote recusado não muda a série; pacote com sobra devolve a sessão de prova', async () => {
    const s = await seedWith(env, {});
    const empty = account(s, 0);
    const full = account(s, 6);
    const l = ledger(empty, full);
    await run(s, withLedger(s, l));
    await expect(change(s, withLedger(s, l), { payment_mode: 'package', package_account_id: empty.id })).rejects.toMatchObject({ code: 'payments.insufficient_balance' });
    expect(await series(s)).toMatchObject({ payment_mode: 'on_site', state: 'active' });

    await setSeries(s, { state: 'paused' });
    await change(s, withLedger(s, l), { payment_mode: 'package', package_account_id: full.id });
    await change(s, withLedger(s, l), { payment_mode: 'package', package_account_id: full.id });
    expect((await series(s)).state).toBe('paused');
    expect(l.open.size).toBe(4);
    expect(full.available).toBe(2);
  });

  it('sinal por atendimento exige o consentimento e guarda o cartão; "no local" volta a série', async () => {
    const s = await seedWith(env, {});
    const l = ledger();
    const deps = withLedger(s, l);
    await setSeries(s, { state: 'awaiting_payment' });
    await expect(change(s, deps, { payment_mode: 'deposit_per_occurrence' })).rejects.toMatchObject({ code: 'series.auto_charge_consent_required' });
    await expect(change(s, deps, { payment_mode: 'deposit_per_occurrence', authorize_auto_charge: true })).rejects.toMatchObject({ code: 'series.auto_charge_consent_required' });
    expect((await series(s)).state).toBe('awaiting_payment');

    const card = newId();
    l.consent(card);
    await setSeries(s, { state: 'paused' });
    await change(s, deps, { payment_mode: 'deposit_per_occurrence', authorize_auto_charge: true });
    const row = await series(s);
    expect(row.payment_mode).toBe('deposit_per_occurrence');
    expect(row.card_authorization_ref).toBe(card);

    await setSeries(s, { state: 'awaiting_payment' });
    await change(s, deps, { payment_mode: 'on_site' });
    expect(await series(s)).toMatchObject({ state: 'active', payment_mode: 'on_site', card_authorization_ref: null });
    expect(await future(s)).toHaveLength(4);
  });

  it('série encerrada ou de outra pessoa não troca', async () => {
    const s = await seedWith(env, {});
    await expect(
      changeSeriesPayment(s.deps, { payment_mode: 'on_site', tenantId: s.tenantId, seriesId: s.seriesId, actor: { kind: 'consumer', consumerId: newId() }, correlationId: newId() }),
    ).rejects.toMatchObject({ code: 'series.not_found' });
    await setSeries(s, { state: 'ended', end_reason: 'manual' });
    await expect(change(s, s.deps, { payment_mode: 'on_site' })).rejects.toMatchObject({ code: 'series.not_active' });
  });
});

describe('falta e cancelamento tardio com pacote (T043; DF D58; REQ-POL-022/026/028)', () => {
  const late = new Date('2026-08-03T10:00:00.000Z');

  async function packageSeries() {
    const s = await seedWith(env, {});
    await policy(s);
    const acc = account(s, 6);
    const l = ledger(acc);
    await usePackage(s, acc);
    await run(s, withLedger(s, l));
    return { s, l, first: (await future(s))[0]! };
  }
  const cancel = (s: Seeded, l: ReturnType<typeof ledger>, appointmentId: string, now: Date) => {
    const { ports, projections } = withLedger(s, l);
    return cancelAppointment(
      { tenantFor: (id) => env.spaces.tenant(id), projections, ports, now: () => now },
      { tenantId: s.tenantId, appointmentId, actorType: 'consumer', actorId: s.consumerId, correlationId: newId() },
    );
  };
  const noShow = (s: Seeded, appointmentId: string) =>
    policyNoShowConsumer(() => env.spaces, () => env.ports.tenancy).handle(null, {
      event_id: newId(),
      event_type: 'scheduling.appointment.no_show.v1',
      version: 1,
      tenant_id: s.tenantId,
      occurred_at: NOW.toISOString(),
      actor: { type: 'system', id: newId() },
      correlation_id: newId(),
      data: { appointment_id: appointmentId, from_state: 'CONFIRMADO', to_state: 'NO_SHOW' },
    } as Envelope);

  it('cancelar tarde mantém a multa em dinheiro e avisa o horário liberado; no prazo, nem multa nem aviso', async () => {
    const { s, l } = await packageSeries();
    const rows = await future(s);
    await cancel(s, l, rows[1]!.appointmentId, late);
    expect(await fees(s)).toHaveLength(0);
    expect(await events(s, 'scheduling.policy.slot_freed_late.v1')).toHaveLength(0);

    await cancel(s, l, rows[0]!.appointmentId, late);
    const [fee, ...rest] = await fees(s);
    expect(rest).toHaveLength(0);
    expect(fee).toMatchObject({ kind: 'late_cancel', state: 'applied' });
    expect(BigInt(fee!.amount_cents)).toBe(4000n);
    expect(await events(s, 'scheduling.policy.slot_freed_late.v1')).toHaveLength(1);
  });

  it('a falta com pacote só consome a sessão; sem pacote, cobra a multa', async () => {
    const { s, first } = await packageSeries();
    expect(first.session).not.toBeNull();
    await noShow(s, first.appointmentId);
    expect(await fees(s)).toHaveLength(0);

    const plain = await seedWith(env, {});
    await policy(plain);
    await run(plain, plain.deps);
    await noShow(plain, (await future(plain))[0]!.appointmentId);
    expect(await fees(plain)).toMatchObject([{ kind: 'no_show' }]);
  });

  it('pausar com uma vez fora do prazo grátis mostra o total antes e só pausa com o "estou ciente"', async () => {
    const { s, l } = await packageSeries();
    const deps = withLedger(s, l, late);
    const input = { tenantId: s.tenantId, seriesId: s.seriesId, actor: { kind: 'consumer' as const, consumerId: s.consumerId }, correlationId: newId(), until: '2026-08-12' };
    await expect(pauseSeries(deps, input)).rejects.toMatchObject({ code: 'series.fees_ack_required' });
    expect((await series(s)).state).toBe('active');
    expect((await future(s)).every((r) => r.state === 'CONFIRMADO')).toBe(true);

    await pauseSeries(deps, { ...input, feesAck: true });
    expect((await series(s)).state).toBe('paused');
    expect(await fees(s)).toMatchObject([{ kind: 'late_cancel' }]);
  });
});
