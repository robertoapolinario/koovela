import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, type Envelope } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { dailyWork, NOW, seed as seedWith, type Seeded } from '../__tests__/series-seed.ts';
import { consumerDeactivatedConsumer } from '../appointments/on-consumer-deactivated.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { Caller } from '../context.ts';
import { workerPorts } from '../plugin.ts';
import { createPolicyVersion } from '../policy/versions.ts';
import { transferProfessional } from './lifecycle.ts';
import { materializeSeries, type MaterializerDeps } from './materializer.ts';
import { noticeEffectivePolicies, seriesCatalogConsumer, seriesPaymentsConsumer, seriesPolicyConsumer, seriesWorkforceConsumer } from './on-events.ts';
import { getSeriesView } from './view.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

const noCache = () => undefined as unknown as FreeTimeCache;
const seed = (opts: Parameters<typeof seedWith>[1] = {}) => seedWith(env, opts);
const at = (s: Seeded, iso: string): MaterializerDeps => ({ ...s.deps, now: () => new Date(iso) });
const run = (s: Seeded, deps: MaterializerDeps = s.deps) => materializeSeries(deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });
const series = (s: Seeded) => s.deps.tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', uuidToBin(s.seriesId)).executeTakeFirstOrThrow();

const envelope = (tenantId: string | null, eventType: string, data: Record<string, unknown>, occurredAt = '2026-08-01T11:00:00.000Z'): Envelope =>
  ({ event_id: newId(), event_type: eventType, version: 1, tenant_id: tenantId, occurred_at: occurredAt, actor: { type: 'system', id: 'test' }, correlation_id: newId(), data }) as Envelope;

async function occurrences(s: Seeded) {
  return s.deps.tenant
    .selectFrom('scheduling_series_occurrence as o')
    .leftJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['o.sequence', 'o.state', 'o.appointment_id', 'a.state as appointment_state', 'a.frozen'])
    .where('o.series_id', '=', uuidToBin(s.seriesId))
    .orderBy('o.sequence')
    .execute();
}

async function events(s: Seeded, type: string) {
  const rows = await s.deps.tenant.selectFrom('scheduling_outbox').select(['event_type', 'payload']).execute();
  return rows.filter((r) => r.event_type === type && JSON.stringify(r.payload).includes(s.seriesId)).map((r) => r.payload as unknown as { data: Record<string, unknown> });
}
const changes = async (s: Seeded) =>
  (await s.deps.tenant.selectFrom('scheduling_series_change').select('kind').where('series_id', '=', uuidToBin(s.seriesId)).execute()).map((c) => c.kind);

const setSeries = (s: Seeded, patch: Record<string, unknown>) =>
  s.deps.tenant.updateTable('scheduling_series').set(patch as never).where('series_id', '=', uuidToBin(s.seriesId)).execute();

/** Grava a reserva de sessão de pacote no agendamento das vezes, como a 012 US8 faz em `frozen`. */
async function reserveSessions(s: Seeded, accountId: string) {
  for (const o of await occurrences(s)) {
    if (!o.appointment_id) continue;
    const frozen = (typeof o.frozen === 'string' ? JSON.parse(o.frozen) : o.frozen) as Record<string, unknown>;
    await s.deps.tenant
      .updateTable('scheduling_appointment')
      .set({ frozen: JSON.stringify({ ...frozen, balance_account_id: accountId, balance_reservation_id: newId() }) })
      .where('appointment_id', '=', o.appointment_id)
      .execute();
  }
}

/** Vezes semanais às 13:00 UTC: 2ª = 03/08, 3ª = 10/08, 4ª = 17/08, 5ª = 24/08 (NOW = 01/08). */
describe('pagamento da série: pacote esgotado e consentimento revogado (T044; REQ-SER-003/044)', () => {
  const payments = (iso = NOW.toISOString()) => seriesPaymentsConsumer(() => env.spaces, () => env.ports, noCache, () => new Date(iso));
  const balance = (s: Seeded, accountId: string, available: number, occurredAt?: string) =>
    envelope(s.tenantId, 'payments.balance.changed.v1', { account_id: accountId, consumer_id: s.consumerId, type: 'consume', quantity: 1, balance: available, available }, occurredAt);

  async function packageSeries() {
    const s = await seed();
    const accountId = newId();
    await run(s);
    await setSeries(s, { payment_mode: 'package', package_account_id: uuidToBin(accountId) });
    return { s, accountId };
  }

  it('sem sessão para as vezes futuras, a série espera o pagamento e avisa uma vez só', async () => {
    const { s, accountId } = await packageSeries();
    expect(await payments().handle(null, balance(s, accountId, 2))).toBe('ignored');
    expect((await series(s)).state).toBe('active');
    expect(await payments().handle(null, balance(s, newId(), 0))).toBe('ignored');
    expect((await series(s)).state).toBe('active');

    const env0 = balance(s, accountId, 0);
    expect(await payments().handle(null, env0)).toBe('applied');
    expect(await payments().handle(null, env0)).toBe('ignored');
    expect((await series(s)).state).toBe('awaiting_payment');
    expect(await events(s, 'scheduling.series.awaiting_payment.v1')).toHaveLength(1);
    expect((await changes(s)).filter((k) => k === 'await_payment')).toHaveLength(1);
    expect((await run(s)).skippedReason).toBe('not_active');
  });

  it('com as 4 futuras já cobertas segue ativa, e espera quando a próxima precisaria de sessão', async () => {
    const { s, accountId } = await packageSeries();
    await reserveSessions(s, accountId);
    expect(await payments().handle(null, balance(s, accountId, 0))).toBe('ignored');
    expect((await series(s)).state).toBe('active');

    // Em 04/08 a 2ª já passou: faltaria criar a 6ª, sem sessão no pacote.
    expect(await payments('2026-08-04T12:00:00.000Z').handle(null, balance(s, accountId, 0, '2026-08-04T11:00:00.000Z'))).toBe('applied');
    expect((await series(s)).state).toBe('awaiting_payment');
  });

  it('evento de antes da troca de pagamento não derruba a escolha do consumidor', async () => {
    const { s, accountId } = await packageSeries();
    await s.deps.tenant
      .insertInto('scheduling_series_change')
      .values({ change_id: uuidToBin(newId()), series_id: uuidToBin(s.seriesId), actor: null, actor_kind: 'consumer', scope: null, from_sequence: null, previous_rule_version_id: null, new_rule_version_id: null, kind: 'change_payment', at: new Date('2026-08-01T12:00:00.000Z') })
      .execute();
    expect(await payments().handle(null, balance(s, accountId, 0, '2026-08-01T11:00:00.000Z'))).toBe('ignored');
    expect((await series(s)).state).toBe('active');
  });

  it('consentimento revogado alcança as séries do cartão em todos os estabelecimentos, e só elas', async () => {
    const card = newId();
    const a = await seed();
    const b = await seed();
    const other = await seed();
    for (const s of [a, b, other]) await run(s);
    // `a` e `b` são do mesmo consumidor, em tenants diferentes; `other` usa outro cartão.
    for (const s of [a, b]) await setSeries(s, { consumer_id: uuidToBin(a.consumerId), payment_mode: 'deposit_per_occurrence', card_authorization_ref: card });
    await setSeries(other, { consumer_id: uuidToBin(a.consumerId), payment_mode: 'deposit_per_occurrence', card_authorization_ref: newId() });
    for (const s of [b, other]) {
      await env.spaces.projections
        .updateTable('scheduling_consumer_appointments_index')
        .set({ consumer_id: uuidToBin(a.consumerId) })
        .where('consumer_id', '=', uuidToBin(s.consumerId))
        .execute();
    }
    const revoked = (consent: string) => envelope(a.tenantId, 'payments.card_consent.revoked.v1', { card_id: card, consumer_id: a.consumerId, consent, revoked_at: '2026-08-01T11:00:00.000Z' });

    expect(await payments().handle(null, revoked('fee'))).toBe('ignored');
    expect((await series(a)).state).toBe('active');
    expect(await payments().handle(null, revoked('recurring'))).toBe('applied');
    expect((await series(a)).state).toBe('awaiting_payment');
    expect((await series(b)).state).toBe('awaiting_payment');
    expect((await series(other)).state).toBe('active');
  });
});

describe('conta excluída e término de vínculo (T044; REQ-SER-042 e edge case)', () => {
  it('conta excluída encerra a série como consumer_deleted, cancela as futuras e não cria outras', async () => {
    const s = await seed({ excludeWork: ['2026-08-10'] });
    await run(s);
    expect((await occurrences(s)).find((o) => o.sequence === 3)?.state).toBe('in_conflict');
    const consumer = consumerDeactivatedConsumer(() => env.spaces);
    // O consumidor usa o relógio real: leva as vezes para o futuro dele.
    await s.deps.tenant.updateTable('scheduling_series_occurrence').set({ planned_start: new Date(Date.now() + 86_400_000) }).where('series_id', '=', uuidToBin(s.seriesId)).where('sequence', '=', 3).execute();
    const env1 = envelope(null, 'identity.consumer.deactivated.v1', { consumer_id: s.consumerId });
    await consumer.handle(null, env1);
    await consumer.handle(null, env1);

    expect(await series(s)).toMatchObject({ state: 'ended', end_reason: 'consumer_deleted' });
    expect(await events(s, 'scheduling.series.ended.v1')).toHaveLength(1);
    const occ = await occurrences(s);
    for (const seq of [2, 4, 5]) expect(occ.find((o) => o.sequence === seq)?.appointment_state).toBe('CANCELADO_USUARIO');
    expect(occ.find((o) => o.sequence === 3)?.state).toBe('skipped');
    expect(await run(s)).toMatchObject({ materialized: 0, skippedReason: 'not_active' });
  });

  it('falha no meio da limpeza não perde o evento: a reentrega encerra a série', async () => {
    const s = await seed();
    await run(s);
    const broken = { ...env.spaces, tenant: (id: string) => {
      const real = env.spaces.tenant(id);
      return new Proxy(real, { get: (t, k) => (k === 'transaction' ? () => ({ execute: (fn: (trx: unknown) => Promise<unknown>) => t.transaction().execute(async (trx) => { await fn(trx); throw new Error('queda'); }) }) : Reflect.get(t, k, t)) });
    } } as typeof env.spaces;
    const env1 = envelope(null, 'identity.consumer.deactivated.v1', { consumer_id: s.consumerId });
    await expect(consumerDeactivatedConsumer(() => broken).handle(null, env1)).rejects.toThrow('queda');
    expect((await series(s)).state).toBe('active');
    await consumerDeactivatedConsumer(() => env.spaces).handle(null, env1);
    expect((await series(s)).state).toBe('ended');
  });

  it('término do vínculo marca a série do profissional, e passar a outro profissional limpa a marca', async () => {
    const s = await seed();
    const outra = await seed({ sameAs: undefined });
    await run(s);
    const consumer = seriesWorkforceConsumer(() => env.spaces);
    const ended = (professionalId: string) => envelope(s.tenantId, 'workforce.engagement.ended.v1', { professional_id: professionalId, business_id: s.businessId, branch_ids: [s.branchId], end_date: '2026-08-14' });
    expect(await consumer.handle(null, ended(outra.proId))).toBe('ignored');
    expect(await consumer.handle(null, ended(s.proId))).toBe('applied');
    expect((await getSeriesView(s.deps.tenant, s.seriesId))?.professional_ends_on).toBe('2026-08-14');

    const other = newId();
    env.state.eligibleByBranchItem.set(`${s.branchId}:service:${s.itemId}`, [
      { professional_id: s.proId, person_id: null, display_name: 'Pro', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
      { professional_id: other, person_id: null, display_name: 'Outra', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
    ] as never);
    env.state.workIntervalsByProBranch.set(`${other}:${s.branchId}`, { version: 'v1', intervals: dailyWork() });
    const caller: Caller = { accountId: newId(), tenantId: s.tenantId, roles: ['manager'], branchScope: [s.branchId], ip: '127.0.0.1', requestId: newId(), correlationId: newId() };
    await transferProfessional(s.deps, { tenantId: s.tenantId, seriesId: s.seriesId, actor: { kind: 'staff', caller }, professionalId: other, fromSequence: 3, correlationId: newId() });
    expect((await getSeriesView(s.deps.tenant, s.seriesId))?.professional_ends_on).toBeNull();
    // Evento reentregue depois da troca: a série já não é do profissional que saiu.
    expect(await consumer.handle(null, ended(s.proId))).toBe('ignored');
    expect((await getSeriesView(s.deps.tenant, s.seriesId))?.professional_ends_on).toBeNull();
  });
});

describe('aviso na hora em que o preço ou a política passa a valer (T046; REQ-SER-013, SC-006; DF D59)', () => {
  const on = () => true;
  const workerFlags = { policyOn: on, paymentsOn: on, loaded: async () => undefined };
  const NOTICE = 'scheduling.series.price_change_notice.v1';
  const catalog = (iso: string) => seriesCatalogConsumer(() => env.spaces, () => env.ports, noCache, () => new Date(iso));

  function changePrice(s: Seeded, cents: bigint) {
    const svc = env.state.services.get(s.itemId) as unknown as Record<string, unknown>;
    env.state.services.set(s.itemId, { ...svc, service_version_id: newId(), price: { amount_cents: cents, currency: 'BRL' } } as never);
  }

  it('avisa com as 4 futuras já criadas, conta as 48 h da vigência e não repete', async () => {
    const s = await seed();
    await run(s);
    const published = (validFrom: string) => envelope(s.tenantId, 'catalog.service.version_published.v1', { item_kind: 'service', item_id: s.itemId, business_id: s.businessId, version_id: newId(), valid_from: validFrom });

    // Só agendada: ainda não vale, e o catálogo publica de novo na ativação.
    changePrice(s, 9500n);
    expect(await catalog('2026-08-01T12:00:00.000Z').handle(null, published('2026-08-02T00:00:00.000Z'))).toBe('ignored');
    expect(await events(s, NOTICE)).toHaveLength(0);

    const active = published('2026-08-02T00:00:00.000Z');
    expect(await catalog('2026-08-02T00:01:00.000Z').handle(null, active)).toBe('applied');
    await catalog('2026-08-02T00:05:00.000Z').handle(null, active);
    const sent = await events(s, NOTICE);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.data).toMatchObject({ previous_price_cents: 8000, new_price_cents: 9500, policy_changed: false, new_terms_from: '2026-08-04T00:01:00.000Z' });
    expect((await getSeriesView(s.deps.tenant, s.seriesId))?.price_notice?.can_end_without_fees).toBe(true);
    // As vezes já criadas ficam, e a 6ª sai com o preço novo quando a 2ª passa, porque as 48 h já correram.
    expect(await run(s, at(s, '2026-08-04T14:00:00.000Z'))).toMatchObject({ materialized: 1 });
    expect(await events(s, NOTICE)).toHaveLength(1);
  });

  it('dois eventos juntos geram um aviso só; outra filial, outro item e série no fim não avisam', async () => {
    const s = await seed();
    const ending = await seed({ afterN: 3 });
    for (const x of [s, ending]) await run(x);
    changePrice(s, 9900n);
    changePrice(ending, 9900n);
    const branchEvent = (x: Seeded, branchId: string) => envelope(x.tenantId, 'catalog.branch_availability.changed.v1', { service_id: x.itemId, branch_id: branchId, business_id: x.businessId, available: true });
    const c = catalog('2026-08-01T12:00:00.000Z');
    expect(await c.handle(null, branchEvent(s, newId()))).toBe('ignored');
    expect(await c.handle(null, envelope(s.tenantId, 'catalog.service.changed.v1', { item_kind: 'service', item_id: newId(), business_id: s.businessId }))).toBe('ignored');
    expect(await c.handle(null, branchEvent(ending, ending.branchId))).toBe('ignored');
    expect(await events(s, NOTICE)).toHaveLength(0);
    expect(await events(ending, NOTICE)).toHaveLength(0);

    await Promise.all([1, 2, 3].map(() => c.handle(null, branchEvent(s, s.branchId))));
    expect(await events(s, NOTICE)).toHaveLength(1);
  });

  const policyInput = (s: Seeded, validFrom: string, now: string) => ({
    tenantId: s.tenantId,
    businessId: s.businessId,
    authorId: newId(),
    authorProfile: 'owner' as const,
    ip: '127.0.0.1',
    requestId: newId(),
    correlationId: newId(),
    freeCancelHours: 24,
    freeRescheduleHours: 24,
    rescheduleLimit: null,
    lateCancelFeePct: 50,
    noShowFeePct: 100,
    graceMinutes: 10,
    blockAppCancelOutsideWindow: false,
    feeForm: 'record_only' as const,
    depositKind: 'percent' as const,
    depositValue: 0n,
    depositPaymentMinutes: 15,
    requireDepositAfterNoShows: null,
    serviceDepositModes: [],
    exceptions: [],
    validFrom: new Date(validFrom),
    now: new Date(now),
  });

  it('política: em vigor avisa pelo evento; agendada avisa só quando chega à vigência, uma vez', async () => {
    const s = await seed();
    const ports: SchedulingPorts = { ...env.ports, policy: workerPorts(() => env.spaces, workerFlags).policy };
    const deps = (iso: string): MaterializerDeps => ({ ...s.deps, ports, now: () => new Date(iso) });
    await createPolicyVersion(s.deps.tenant, policyInput(s, '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z'));
    await run(s, deps('2026-08-01T10:00:00.000Z'));

    const consumer = (iso: string) => seriesPolicyConsumer(() => env.spaces, () => ports, noCache, () => new Date(iso));
    const v2 = await createPolicyVersion(s.deps.tenant, policyInput(s, '2026-08-02T00:00:00.000Z', '2026-08-01T11:00:00.000Z'));
    const changed = envelope(s.tenantId, 'scheduling.policy.changed.v1', { policy_version_id: v2.policy_version_id, business_id: s.businessId, valid_from: '2026-08-02T00:00:00.000Z', status: 'scheduled' });
    expect(await consumer('2026-08-01T11:00:00.000Z').handle(null, changed)).toBe('ignored');
    expect(await noticeEffectivePolicies(deps('2026-08-01T23:59:00.000Z'), { tenantId: s.tenantId })).toBe(0);
    expect(await events(s, NOTICE)).toHaveLength(0);

    expect(await noticeEffectivePolicies(deps('2026-08-02T00:01:00.000Z'), { tenantId: s.tenantId })).toBe(1);
    expect(await noticeEffectivePolicies(deps('2026-08-02T00:02:00.000Z'), { tenantId: s.tenantId })).toBe(0);
    const sent = await events(s, NOTICE);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.data).toMatchObject({ policy_changed: true, new_terms_from: '2026-08-04T00:01:00.000Z' });

    const v3 = await createPolicyVersion(s.deps.tenant, policyInput(s, '2026-08-03T00:00:00.000Z', '2026-08-03T00:00:00.000Z'));
    const now3 = envelope(s.tenantId, 'scheduling.policy.changed.v1', { policy_version_id: v3.policy_version_id, business_id: s.businessId, valid_from: '2026-08-03T00:00:00.000Z', status: 'active' });
    expect(await consumer('2026-08-03T00:00:01.000Z').handle(null, now3)).toBe('applied');
    expect(await events(s, NOTICE)).toHaveLength(2);
  });

  it('as portas do workers leem a política local, para não congelar política nula nem avisar em falso', async () => {
    const s = await seed();
    const v1 = await createPolicyVersion(s.deps.tenant, policyInput(s, '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z'));
    let loaded = false;
    const ports = workerPorts(() => env.spaces, { policyOn: () => loaded, paymentsOn: on, loaded: async () => void (loaded = true) });
    const got = await ports.policy!.getActivePolicyVersion!({ tenantId: s.tenantId, businessId: s.businessId, branchId: s.branchId, itemKind: 'service', itemId: s.itemId, at: NOW });
    expect(got?.policy_version_id).toBe(v1.policy_version_id);
  });
});
