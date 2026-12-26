import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AppError } from '@koovela/platform-errors';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { NOW, seed as seedWith, type Seeded } from '../__tests__/series-seed.ts';
import { expireAppointmentDrafts } from '../appointments/expire.ts';
import { paymentApprovedConsumer } from '../appointments/on-payment-approved.ts';
import { parseFrozen } from '../appointments/transition.ts';
import { httpPaymentsClient } from '../clients/payments.ts';
import { changeSeriesPayment } from './change-payment.ts';
import { chargeSeriesDeposits } from './deposit-charge.ts';
import { pauseSeries, runLifecycleTick } from './lifecycle.ts';
import { materializeSeries, type MaterializerDeps } from './materializer.ts';
import { changeOccurrences } from './scope.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const MIN = 60_000;
const at = (ms: number) => new Date(NOW.getTime() + ms);

/** 012 falsa com a regra do contrato: uma tentativa por agendamento, e a repetição devolve a mesma resposta. */
function psp() {
  const attempts = new Map<string, string>();
  const calls: { appointmentId: string; savedCardId: string; seriesId: string }[] = [];
  let answer: () => string = () => 'approved';
  let card = newId();
  return {
    calls,
    card: () => card,
    useCard: (c: string) => (card = c),
    answers: (a: () => string) => (answer = a),
    port: {
      getRecurringConsent: async () => ({ saved_card_id: card, consent_recurring_at: NOW.toISOString() }),
      createRecurringCharge: async (i: { tenantId: string; appointmentId: string; savedCardId: string; seriesId: string }) => {
        calls.push({ appointmentId: i.appointmentId, savedCardId: i.savedCardId, seriesId: i.seriesId });
        const state = attempts.get(i.appointmentId) ?? answer();
        attempts.set(i.appointmentId, state);
        return { payment_id: newId(), state };
      },
    },
  };
}
type Psp = ReturnType<typeof psp>;

const unavailable = (): never => {
  throw new Error('payments createRecurringCharge falhou: 503');
};
const refuse = (code: string, status: number) => (): never => {
  throw new AppError(code, status);
};

const depsAt = (s: Seeded, p: Psp, now: Date, depositCents: bigint | null = 2400n): MaterializerDeps => ({
  ...s.deps,
  ports: {
    ...env.ports,
    payments: p.port,
    policy: {
      getActivePolicyVersion: async () => ({
        policy_version_id: '00000000-0000-7000-8000-0000000000aa',
        requires_payment: depositCents !== null,
        deposit_cents: depositCents,
        summary_text: null,
      }),
    } as never,
  },
  now: () => now,
});

const setSeries = (s: Seeded, patch: Record<string, unknown>) =>
  s.deps.tenant.updateTable('scheduling_series').set(patch as never).where('series_id', '=', uuidToBin(s.seriesId)).execute();
const run = (s: Seeded, deps: MaterializerDeps) => materializeSeries(deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });
const charge = (s: Seeded, deps: MaterializerDeps) => chargeSeriesDeposits(deps, { tenantId: s.tenantId });
const expire = (s: Seeded, now: Date) => expireAppointmentDrafts({ tenant: s.deps.tenant, projections: s.deps.projections, now: () => now }, s.tenantId);
const byConsumer = (s: Seeded) => ({ tenantId: s.tenantId, seriesId: s.seriesId, actor: { kind: 'consumer' as const, consumerId: s.consumerId }, correlationId: newId() });

async function depositSeries(p: Psp, depositCents: bigint | null = 2400n): Promise<Seeded> {
  const s = await seedWith(env, {});
  await setSeries(s, { payment_mode: 'deposit_per_occurrence', card_authorization_ref: p.card() });
  await run(s, depsAt(s, p, NOW, depositCents));
  return s;
}

/** Vezes depois da 1ª (o agendamento de origem), com o agendamento atual. */
async function future(s: Seeded) {
  const rows = await s.deps.tenant
    .selectFrom('scheduling_series_occurrence as o')
    .leftJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['o.sequence', 'o.planned_start', 'o.state', 'o.deposit_charge', 'o.appointment_id', 'a.state as appointment_state', 'a.frozen'])
    .where('o.series_id', '=', uuidToBin(s.seriesId))
    .where('o.sequence', '>', 1)
    .orderBy('o.sequence')
    .execute();
  return rows.map((r) => ({
    sequence: r.sequence,
    start: new Date(r.planned_start).toISOString(),
    state: r.appointment_state,
    charge: r.deposit_charge,
    appointmentId: r.appointment_id ? binToUuid(r.appointment_id) : null,
    deposit: parseFrozen(r.frozen).deposit_due_cents ?? null,
  }));
}
const states = async (s: Seeded) => (await future(s)).map((o) => o.state);
const seriesState = async (s: Seeded) =>
  (await s.deps.tenant.selectFrom('scheduling_series').select('state').where('series_id', '=', uuidToBin(s.seriesId)).executeTakeFirstOrThrow()).state;
const events = async (s: Seeded, type: string) =>
  (await s.deps.tenant.selectFrom('scheduling_outbox').select(['event_type', 'payload']).execute())
    .filter((r) => r.event_type === type)
    .map((r) => ((typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { data: Record<string, unknown> }).data);
const DECLINED = 'scheduling.series_occurrence.deposit_declined.v1';
const four = <T>(v: T): T[] => [v, v, v, v];

describe('sinal de cada vez da série cobrado no cartão (T043; REQ-SER-003)', () => {
  it('cada vez nasce esperando o sinal e é cobrada uma vez só, no cartão autorizado', async () => {
    const p = psp();
    const s = await depositSeries(p);
    const born = await future(s);
    expect(born.map((o) => [o.state, o.charge, o.deposit])).toEqual(four(['PENDENTE_PAGAMENTO', 'pending', '2400']));
    expect(await events(s, 'scheduling.appointment.payment_pending.v1')).toHaveLength(4);
    expect(await events(s, 'scheduling.appointment.confirmed.v1')).toHaveLength(0);
    const index = await s.deps.projections.selectFrom('scheduling_consumer_appointments_index').select('state').where('consumer_id', '=', uuidToBin(s.consumerId)).execute();
    expect(index.map((r) => r.state)).toEqual(four('PENDENTE_PAGAMENTO'));

    const deps = depsAt(s, p, at(MIN));
    await charge(s, deps);
    await charge(s, deps);
    expect(p.calls).toEqual(born.map((o) => ({ appointmentId: o.appointmentId, savedCardId: p.card(), seriesId: s.seriesId })));
    expect((await future(s)).map((o) => o.charge)).toEqual(four('sent'));
    expect(await events(s, DECLINED)).toHaveLength(0);
  });

  it('o pagamento aprovado confirma a vez, sem contar no limite de agendamentos futuros (REQ-SER-005)', async () => {
    const p = psp();
    const s = await depositSeries(p);
    await charge(s, depsAt(s, p, at(MIN)));
    const consumer = paymentApprovedConsumer(() => env.spaces);
    for (const o of await future(s)) {
      const data = { payment_id: newId(), appointment_id: o.appointmentId };
      await consumer.handle(undefined as never, createEnvelope({ event_type: 'payments.payment.approved.v1', tenant_id: s.tenantId, actor: { type: 'system', id: 'payments' }, correlation_id: newId(), data }));
    }
    expect(await states(s)).toEqual(four('CONFIRMADO'));
    const counter = await s.deps.tenant.selectFrom('scheduling_consumer_future_counter').select('future_count').where('consumer_id', '=', uuidToBin(s.consumerId)).executeTakeFirst();
    expect(Number(counter?.future_count ?? 0)).toBe(0);
  });

  it('cartão recusado: avisa, espera o prazo, libera o horário e não cria nem cobra vezes novas', async () => {
    const p = psp();
    p.answers(() => 'failed');
    const s = await depositSeries(p);
    const charged = at(20 * MIN);
    await charge(s, depsAt(s, p, charged));
    await charge(s, depsAt(s, p, charged));
    expect((await future(s)).map((o) => [o.state, o.charge])).toEqual(four(['PENDENTE_PAGAMENTO', 'declined']));
    const notices = await events(s, DECLINED);
    expect(notices).toHaveLength(4);
    expect(notices[0]).toMatchObject({ series_id: s.seriesId, sequence: 2, reason: 'card_declined' });

    // O prazo conta da cobrança, não da criação.
    expect(await expire(s, at(34 * MIN))).toBe(0);
    expect(await expire(s, at(36 * MIN))).toBe(4);
    expect(await states(s)).toEqual(four('EXPIRADO'));

    const nextDay = depsAt(s, p, at(24 * 60 * MIN));
    await run(s, nextDay);
    await charge(s, nextDay);
    await runLifecycleTick(nextDay, { tenantId: s.tenantId });
    expect(await future(s)).toHaveLength(4);
    expect(p.calls).toHaveLength(4);
    expect(await seriesState(s)).toBe('active');
  });

  it('trocar o cartão recria as mesmas vezes vencidas e cobra o cartão novo', async () => {
    const p = psp();
    p.answers(() => 'failed');
    const s = await depositSeries(p);
    await charge(s, depsAt(s, p, at(MIN)));
    await expire(s, at(20 * MIN));
    const before = await future(s);

    const card = newId();
    p.useCard(card);
    p.answers(() => 'approved');
    const later = depsAt(s, p, at(60 * MIN));
    await changeSeriesPayment(later, { ...byConsumer(s), payment_mode: 'deposit_per_occurrence', authorize_auto_charge: true });
    const after = await future(s);
    expect(after.map((o) => [o.sequence, o.start])).toEqual(before.map((o) => [o.sequence, o.start]));
    expect(after.map((o) => [o.state, o.charge])).toEqual(four(['PENDENTE_PAGAMENTO', 'pending']));

    await charge(s, later);
    expect(p.calls.slice(4)).toEqual(after.map((o) => ({ appointmentId: o.appointmentId, savedCardId: card, seriesId: s.seriesId })));
    // Rodar de novo não recria o que já foi recriado.
    await run(s, depsAt(s, p, at(61 * MIN)));
    expect((await future(s)).map((o) => o.appointmentId)).toEqual(after.map((o) => o.appointmentId));
  });

  it('vez vencida cujo horário foi ocupado volta em conflito, com aviso', async () => {
    const p = psp();
    p.answers(() => 'failed');
    const s = await depositSeries(p);
    await charge(s, depsAt(s, p, at(MIN)));
    await expire(s, at(20 * MIN));
    env.state.workIntervalsByProBranch.set(`${s.proId}:${s.branchId}`, { version: 'v2', intervals: [] });
    await changeSeriesPayment(depsAt(s, p, at(60 * MIN)), { ...byConsumer(s), payment_mode: 'deposit_per_occurrence', authorize_auto_charge: true });
    const rows = await s.deps.tenant.selectFrom('scheduling_series_occurrence').select(['state', 'appointment_id']).where('series_id', '=', uuidToBin(s.seriesId)).where('sequence', '>', 1).execute();
    expect(rows).toEqual(four({ state: 'in_conflict', appointment_id: null }));
    expect(await events(s, 'scheduling.series_occurrence.in_conflict.v1')).toHaveLength(4);
  });

  it('pagamentos fora do ar: a vez não vence e a mesma cobrança é repetida até responder', async () => {
    const p = psp();
    p.answers(unavailable);
    const s = await depositSeries(p);
    await charge(s, depsAt(s, p, at(MIN)));
    expect(await expire(s, at(120 * MIN))).toBe(0);
    expect((await future(s)).map((o) => [o.state, o.charge])).toEqual(four(['PENDENTE_PAGAMENTO', 'pending']));

    p.answers(() => 'approved');
    await charge(s, depsAt(s, p, at(121 * MIN)));
    expect((await future(s)).map((o) => o.charge)).toEqual(four('sent'));
    expect(new Set(p.calls.map((c) => c.appointmentId)).size).toBe(4);
  });

  it('consentimento revogado: a série passa a esperar pagamento', async () => {
    const p = psp();
    p.answers(refuse('payments.card_consent_required', 403));
    const s = await depositSeries(p);
    await charge(s, depsAt(s, p, at(MIN)));
    expect(await seriesState(s)).toBe('awaiting_payment');
    expect(await events(s, 'scheduling.series.awaiting_payment.v1')).toHaveLength(1);
  });

  it.each([
    ['payments.card_blocked', 403],
    ['payments.card_expired', 422],
    ['payments.card_not_found', 404],
  ])('%s avisa como recusa e a série segue ativa', async (code, status) => {
    const p = psp();
    p.answers(refuse(code, status));
    const s = await depositSeries(p);
    await charge(s, depsAt(s, p, at(MIN)));
    expect((await events(s, DECLINED)).map((d) => d.reason)).toEqual(four(code.slice('payments.'.length)));
    expect(await seriesState(s)).toBe('active');
  });

  it('já pago ou esperando a resposta do PSP não gera aviso de recusa', async () => {
    const p = psp();
    p.answers(refuse('payments.unknown_state_pending', 409));
    const s = await depositSeries(p);
    await charge(s, depsAt(s, p, at(MIN)));
    expect((await future(s)).map((o) => o.charge)).toEqual(four('sent'));
    expect(await events(s, DECLINED)).toHaveLength(0);
  });

  it('política sem sinal: a vez nasce confirmada e nada é cobrado', async () => {
    const p = psp();
    const s = await depositSeries(p, null);
    expect((await future(s)).map((o) => [o.state, o.charge, o.deposit])).toEqual(four(['CONFIRMADO', null, null]));
    await charge(s, depsAt(s, p, at(MIN)));
    expect(p.calls).toHaveLength(0);
  });

  it('com o sinal em aberto, dá para pausar e cancelar, mas remarcar é recusado sem mudar nada', async () => {
    const p = psp();
    const s = await depositSeries(p);
    const deps = depsAt(s, p, at(MIN));
    const before = await future(s);
    await expect(
      changeOccurrences(deps, { ...byConsumer(s), sequence: 2, action: 'reschedule', scope: 'this_and_following', start: '2026-08-04T15:00:00.000Z' }),
    ).rejects.toMatchObject({ code: 'series.deposit_pending' });
    expect(await future(s)).toEqual(before);

    await pauseSeries(deps, { ...byConsumer(s), until: '2026-08-31' });
    expect(await seriesState(s)).toBe('paused');
    expect(await states(s)).toEqual(four('CANCELADO_USUARIO'));
    await charge(s, deps);
    expect(p.calls).toHaveLength(0);
  });

  it('troca para "no local" antes da cobrança não cobra mais o cartão', async () => {
    const p = psp();
    const s = await depositSeries(p);
    await setSeries(s, { payment_mode: 'on_site', card_authorization_ref: null });
    await charge(s, depsAt(s, p, at(MIN)));
    expect(p.calls).toHaveLength(0);
    expect(await expire(s, at(20 * MIN))).toBe(4);
  });
});

describe('cliente da rota de cobrança recorrente da 012', () => {
  it('envia a chave fixa e só os campos do contrato; recusa vira AppError e indisponibilidade não', async () => {
    const seen: { url: string | undefined; method: string | undefined; headers: IncomingMessage['headers']; body: unknown }[] = [];
    let reply = { status: 201, body: { payment_id: 'pmt_1', state: 'approved' } as Record<string, unknown> };
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        seen.push({ url: req.url, method: req.method, headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) });
        res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
      });
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    try {
      const client = httpPaymentsClient({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: () => 'segredo-de-teste' });
      const input = { tenantId: newId(), appointmentId: newId(), savedCardId: 'crd_1', seriesId: newId() };
      expect(await client.createRecurringCharge!(input)).toEqual({ payment_id: 'pmt_1', state: 'approved' });
      expect(seen[0]).toMatchObject({
        url: `/v1/internal/payments/appointments/${input.appointmentId}/recurring-charge`,
        method: 'POST',
        headers: { authorization: 'Bearer segredo-de-teste', 'x-tenant-id': input.tenantId, 'idempotency-key': `${input.appointmentId}:recurring-charge` },
        body: { saved_card_id: 'crd_1', series_id: input.seriesId },
      });
      expect(Object.keys(seen[0]!.body as object).sort()).toEqual(['saved_card_id', 'series_id']);

      reply = { status: 403, body: { code: 'payments.card_blocked' } };
      await expect(client.createRecurringCharge!(input)).rejects.toMatchObject({ code: 'payments.card_blocked' });
      reply = { status: 503, body: { code: 'payments.psp_unavailable' } };
      await expect(client.createRecurringCharge!(input)).rejects.not.toBeInstanceOf(AppError);
    } finally {
      server.close();
    }
  });
});
