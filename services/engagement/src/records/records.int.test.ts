import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { readAuditOutbox } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { trustedActor, uuidToBin } from '@koovela/platform-tenancy';
import { appointment, appointmentEvent, completedEvent, GW_TOKEN, outboxOf, startEngagementEnv, type Appointment, type EngagementEnv } from '../__tests__/engagement-env.ts';
import { deliver, eventOf, recordsApp, recordsPorts, teamHeaders, type As, type Client } from '../__tests__/records-env.ts';
import { domainModule } from '../index.ts';
import { sharedSpaces, type EngagementSpaces } from '../tenant-db.ts';
import { recordContactsJob } from './contacts.ts';

/**
 * Spec 020 US5/US6 (T030, T035; REQ-ANO-040 a 045): os fatos entram pelos eventos reais da 007, 009, 012 e 013,
 * recebidos pelos consumidores registrados no domínio, e saem pelas rotas do painel.
 */
const NOW = new Date('2026-08-10T12:00:00.000Z');
const DAY = 86_400_000;
const daysAgo = (n: number): Date => new Date(NOW.getTime() - n * DAY);
const FRESH = Math.floor(NOW.getTime() / 1000) - 60;

let env: EngagementEnv;
let spaces: EngagementSpaces;
let app: FastifyInstance;
let tenant: string;
let other: string;

const business = newId();
const otherBusiness = newId();
const [centro, sul] = [newId(), newId()];
const [ana, joao, bia, semVisita] = [newId(), newId(), newId(), newId()];
const [proAccount, proId] = [newId(), newId()];
const clients = new Map<string, Client>([
  [ana, { name: 'Ángela Souza', phone: '+5511988885555', email: 'angela@example.com' }],
  [joao, { name: '=João "Jô" Silva', phone: '+5511977777777', email: null }],
  [bia, { name: 'Bia Lima', phone: '+5511966666666', email: null }],
  [semVisita, { name: 'Caio Dias', phone: '+5511955555555', email: null }],
]);

const call = (method: 'GET' | 'PUT' | 'POST', url: string, as: As, payload?: Record<string, unknown>, tenantId = tenant) =>
  app.inject({ method, url, headers: teamHeaders(tenantId, as), ...(payload ? { payload } : {}) });
const owner: As = { role: 'owner' };
const manager = (branches: string[], grants: string[] = []): As => ({ role: 'manager', branches, grants });
const names = (res: { json(): { items: { display_name: string }[] } }): string[] => res.json().items.map((i) => i.display_name);

const at = (consumerId: string, branchId: string, over: Partial<Appointment> = {}): Appointment =>
  appointment(tenant, { consumerId, businessId: business, branchId, professionalId: newId(), ...over });
const paid = (a: Appointment, cents: bigint, when: Date, paymentId = newId()) =>
  eventOf(a.tenantId, 'payments.payment.approved.v1', { payment_id: paymentId, appointment_id: a.appointmentId, amount_cents: Number(cents), psp_fee_cents: 0, currency: 'BRL', method: 'pix' }, when);

beforeAll(async () => {
  env = await startEngagementEnv();
  spaces = env.openSpaces();
  [tenant, other] = [await env.provision(), await env.provision()];
  const ports = recordsPorts(clients, new Map([[tenant, business], [other, otherBusiness]]));
  app = await recordsApp(spaces, {
    ports,
    now: () => NOW,
    // A 007 conhece a conta; o id na equipe é outro.
    team: { ownProfessionalId: async (_t, headers) => (trustedActor(headers, GW_TOKEN)?.subject_id === proAccount ? proId : null) },
  });

  // Ana: duas visitas no Centro e uma falta no Sul; uma visita há mais de 12 meses.
  const recent = at(ana, centro, { startAt: daysAgo(10), professionalId: proId });
  const before = at(ana, centro, { startAt: daysAgo(40) });
  const old = at(ana, centro, { startAt: daysAgo(400) });
  const missed = at(ana, sul, { startAt: daysAgo(20) });
  await deliver(completedEvent(recent, daysAgo(10)), completedEvent(before, daysAgo(40)), completedEvent(old, daysAgo(400)), appointmentEvent(missed, 'no_show', 'NO_SHOW', daysAgo(20)));

  const refunded = newId();
  const voided = newId();
  const onSite = (id: string, cents: bigint) =>
    eventOf(tenant, 'payments.payment.on_site_recorded.v1', { payment_id: id, appointment_id: before.appointmentId, kind: 'remainder', method: 'on_site_cash', origin: 'off_platform', amount_cents: Number(cents), currency: 'BRL' }, daysAgo(40));
  await deliver(
    paid(recent, 10_000n, daysAgo(10)),
    paid(old, 99_900n, daysAgo(400)),
    // A devolução pode chegar antes do pagamento.
    eventOf(tenant, 'payments.refund.succeeded.v1', { refund_id: newId(), payment_id: refunded, appointment_id: before.appointmentId, origin: 'manual', amount_cents: 2_000, currency: 'BRL', psp_refund_ref: 'x', reason: 'y' }, daysAgo(39)),
    paid(before, 5_000n, daysAgo(40), refunded),
    onSite(voided, 7_700n),
    eventOf(tenant, 'payments.payment.voided.v1', { payment_id: voided, appointment_id: before.appointmentId, method: 'on_site_cash', amount_cents: 7_700, voided_at: daysAgo(39).toISOString(), voided_by_role: 'owner' }, daysAgo(39)),
  );

  const series = newId();
  const ended = newId();
  const seriesEvent = (id: string, event: string, state: string, when: Date) =>
    eventOf(tenant, `scheduling.series.${event}.v1`, { series_id: id, consumer_id: ana, kind: 'service', state, scope: null, rule_version_id: newId() }, when);
  const occurrence = (id: string, a: Appointment) =>
    eventOf(tenant, 'scheduling.series_occurrence.materialized.v1', { series_id: id, sequence: 1, appointment_id: a.appointmentId, planned_start: a.startAt.toISOString(), reason: null }, daysAgo(50));
  await deliver(
    seriesEvent(series, 'created', 'active', daysAgo(50)),
    occurrence(series, recent),
    seriesEvent(ended, 'ended', 'ended', daysAgo(5)),
    seriesEvent(ended, 'created', 'active', daysAgo(60)),
    occurrence(ended, before),
  );

  const balance = (accountId: string, left: number, expires: Date, when: Date) =>
    eventOf(tenant, 'payments.balance.changed.v1', { account_id: accountId, consumer_id: ana, business_id: business, entry_type: 'debit', type: 'debit', quantity: 1, balance: left, reserved: 0, available: left, expires_at: expires.toISOString() }, when);
  const account = newId();
  await deliver(balance(account, 3, daysAgo(-30), daysAgo(1)), balance(account, 4, daysAgo(-30), daysAgo(2)), balance(newId(), 9, daysAgo(1), daysAgo(90)));

  // João só no Sul; Bia sumida há 90 dias no Centro; Caio só chegou a segurar um horário.
  const j = at(joao, sul, { startAt: daysAgo(5) });
  const b = at(bia, centro, { startAt: daysAgo(90) });
  await deliver(completedEvent(j, daysAgo(5)), paid(j, 30_000n, daysAgo(5)), completedEvent(b, daysAgo(90)), appointmentEvent(at(semVisita, centro), 'expired', 'EXPIRADO', daysAgo(3)));
  // A mesma Ana em outro estabelecimento.
  await deliver(completedEvent(appointment(other, { consumerId: ana, businessId: otherBusiness, startAt: daysAgo(2) }), daysAgo(2)));

  const job = recordContactsJob({ spaces: () => spaces, enabled: async () => () => true, ports: () => ports, now: () => NOW });
  expect(domainModule.jobs?.map((i) => i.name)).toContain(job.name);
  await job.run(spaces.global as never);
}, 240_000);

afterAll(async () => {
  await app?.close();
  await sharedSpaces().destroy();
  await env?.stop();
});

const record = (consumerId: string, as: As, tenantId = tenant) => call('GET', `/v1/tenant/consumers/${consumerId}/record`, as, undefined, tenantId);

describe('ficha do consumidor (US5)', () => {
  it('junta agenda, pagamentos, séries e saldos na janela de 12 meses', async () => {
    const res = await record(ana, owner);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      business_id: business,
      display_name: 'Ángela Souza',
      phone: '+5511988885555',
      phone_masked: '(11) 9••••-5555',
      email: 'angela@example.com',
      summary: { last_visit_at: daysAgo(10).toISOString(), visits_12m: 2, no_shows_12m: 1, spend_12m_cents: 13_000, active_series: 1, package_balances: 3, reviews_count: 0, has_active_alert: false },
    });
    expect(res.json().history.map((h: Record<string, unknown>) => [h.state, h.paid_cents])).toEqual([
      ['CONCLUIDO', 10_000],
      ['NO_SHOW', 0],
      ['CONCLUIDO', 3_000],
      ['CONCLUIDO', 99_900],
    ]);
  });

  it('evento repetido não conta duas vezes', async () => {
    const again = paid(at(bia, centro), 500n, daysAgo(3));
    await deliver(again, again);
    const rows = await spaces.tenant(tenant).selectFrom('engagement_records_payment').selectAll().where('payment_id', '=', String(again.data.payment_id)).execute();
    expect(rows.map((r) => Number(r.amount_cents))).toEqual([500]);
  });

  it('Gerente vê só a própria filial e o gasto só com a liberação; Recepção vê contato, sem gasto', async () => {
    expect((await record(ana, manager([sul]))).json()).toMatchObject({ phone: '+5511988885555', summary: { visits_12m: 0, no_shows_12m: 1, spend_12m_cents: null, active_series: 0 } });
    expect((await record(ana, manager([centro], ['manager.billing.view']))).json().summary).toMatchObject({ visits_12m: 2, no_shows_12m: 0, spend_12m_cents: 13_000 });
    expect((await record(ana, { role: 'receptionist', branches: [centro] })).json()).toMatchObject({ email: 'angela@example.com', summary: { spend_12m_cents: null } });
    expect((await record(joao, manager([centro]))).statusCode).toBe(404);
    expect((await record(joao, manager([]))).statusCode).toBe(404);
  });

  it('Colaborador vê a ficha de quem atende, com celular mascarado; os demais respondem 404', async () => {
    const mine = await record(ana, { role: 'professional', accountId: proAccount });
    expect(mine.json()).toMatchObject({ phone: null, email: null, phone_masked: '(11) 9••••-5555', summary: { spend_12m_cents: null } });
    expect((await record(joao, { role: 'professional', accountId: proAccount })).statusCode).toBe(404);
  });

  it('Suporte em sessão vê mascarado e não altera preferências', async () => {
    expect((await record(ana, { role: 'support' })).json()).toMatchObject({ phone: null, email: null, phone_masked: '(11) 9••••-5555', summary: { spend_12m_cents: null } });
    expect((await call('PUT', `/v1/tenant/consumers/${ana}/profile`, { role: 'support' }, { preferred_name: 'X' })).statusCode).toBe(403);
  });

  it('nada de outro estabelecimento aparece (REQ-ANO-042)', async () => {
    expect((await record(ana, owner, other)).json().summary).toMatchObject({ visits_12m: 1, spend_12m_cents: 0, no_shows_12m: 0 });
    expect((await record(joao, owner, other)).statusCode).toBe(404);
    expect((await call('GET', `/v1/tenant/consumers/${ana}/record?business_id=${business}`, owner, undefined, other)).statusCode).toBe(404);
  });

  it('preferências: campo ausente não muda, nulo apaga e quem não alcança a ficha não grava', async () => {
    const url = `/v1/tenant/consumers/${ana}/profile`;
    const first = await call('PUT', url, { role: 'receptionist', branches: [centro] }, { preferred_name: 'Angel', operational_note: 'Prefere manhã', tags: ['vip', 'vip', 'noiva'] });
    expect(first.json()).toMatchObject({ preferred_name: 'Angel', operational_note: 'Prefere manhã', tags: ['vip', 'noiva'] });
    expect((await call('PUT', url, owner, { operational_note: null })).json()).toMatchObject({ preferred_name: 'Angel', operational_note: null, tags: ['vip', 'noiva'] });
    expect((await call('PUT', url, owner, { operational_note: 'x'.repeat(501) })).statusCode).toBe(400);
    expect((await call('PUT', `/v1/tenant/consumers/${joao}/profile`, manager([centro]), { preferred_name: 'J' })).statusCode).toBe(404);
  });
});

describe('base de consumidores (US6)', () => {
  const base = (query: string, as: As = owner, tenantId = tenant) => call('GET', `/v1/tenant/consumers${query}`, as, undefined, tenantId);

  it('lista os clientes, do atendimento mais recente ao mais antigo, com total e páginas', async () => {
    const all = await base('');
    expect(all.json().total).toBe(3);
    expect(names(all)).toEqual(['=João "Jô" Silva', 'Ángela Souza', 'Bia Lima']);
    expect(all.json().items[1]).toMatchObject({ visits_12m: 2, spend_12m_cents: 13_000, no_shows_12m: 1, phone_masked: '(11) 9••••-5555' });
    expect(all.body).not.toContain('988885555');
    const page1 = await base('?limit=2');
    const page2 = await base(`?limit=2&cursor=${page1.json().next_cursor}`);
    expect([...names(page1), ...names(page2)]).toEqual(names(all));
    expect(page2.json().next_cursor).toBeNull();
  });

  it('busca pelo começo do nome, sem acento, ou pelo celular completo; parte do celular não acha', async () => {
    expect(names(await base('?q=ang'))).toEqual(['Ángela Souza']);
    expect(names(await base(`?q=${encodeURIComponent('(11) 97777-7777')}`))).toEqual(['=João "Jô" Silva']);
    expect(names(await base('?q=7777'))).toEqual([]);
    expect(names(await base('?q=%25'))).toEqual([]);
  });

  it('filtra por sumiço, frequência, gasto, faltas, novidade, etiqueta e filial', async () => {
    expect(names(await base(`?last_visit_before=${daysAgo(60).toISOString()}`))).toEqual(['Bia Lima']);
    expect(names(await base('?min_visits_12m=2'))).toEqual(['Ángela Souza']);
    expect(names(await base('?min_spend_12m_cents=20000'))).toEqual(['=João "Jô" Silva']);
    expect(names(await base('?min_no_shows_12m=1'))).toEqual(['Ángela Souza']);
    expect(names(await base(`?first_seen_after=${daysAgo(30).toISOString()}`))).toEqual(['=João "Jô" Silva']);
    expect(names(await base('?tag=noiva'))).toEqual(['Ángela Souza']);
    expect(names(await base(`?branch_id=${centro}`))).toEqual(['Ángela Souza', 'Bia Lima']);
  });

  it('Gerente e Recepção veem só as próprias filiais; Colaborador não vê a base', async () => {
    const seen = await base('', manager([sul]));
    expect(names(seen)).toEqual(['=João "Jô" Silva', 'Ángela Souza']);
    expect(seen.json().items.map((i: Record<string, unknown>) => i.spend_12m_cents)).toEqual([null, null]);
    expect(names(await base(`?branch_id=${centro}`, manager([sul])))).toEqual([]);
    expect(names(await base('', manager([])))).toEqual([]);
    expect((await base('?min_spend_12m_cents=1', { role: 'receptionist', branches: [sul] })).statusCode).toBe(403);
    expect((await base('', { role: 'professional', accountId: proAccount })).statusCode).toBe(403);
    expect((await base('', { role: 'support' })).json().items[0].spend_12m_cents).toBeNull();
  });

  it('conta desativada na 003 perde o nome na base', async () => {
    const gone = newId();
    clients.set(gone, { name: 'Zeca Reis', phone: '+5511944444444', email: null });
    await deliver(completedEvent(appointment(other, { consumerId: gone, businessId: otherBusiness }), daysAgo(1)));
    const job = recordContactsJob({ spaces: () => spaces, enabled: async () => () => true, ports: () => recordsPorts(clients, new Map()), now: () => NOW });
    await job.run(spaces.global as never);
    expect(names(await base('?q=zeca', owner, other))).toEqual(['Zeca Reis']);
    await deliver({ ...eventOf(other, 'identity.consumer.deactivated.v1', { consumer_id: gone, erasure_request_id: newId() }, NOW), tenant_id: null });
    expect(names(await base('?q=zeca', owner, other))).toEqual([]);
  });
});

describe('exportação da base (US6, REQ-ANO-044)', () => {
  const url = '/v1/tenant/consumers/export';

  it('só o Proprietário, com segundo fator de até 5 minutos', async () => {
    expect((await call('POST', url, { ...manager([centro]), authTime: FRESH }, {})).statusCode).toBe(403);
    expect((await call('POST', url, { role: 'support', authTime: FRESH }, {})).statusCode).toBe(403);
    const stale = await call('POST', url, { role: 'owner', authTime: FRESH - 600 }, {});
    expect([stale.statusCode, stale.json().code]).toEqual([403, 'identity.step_up_required']);
  });

  it('traz a base inteira com contato e etiquetas, sem fórmula de planilha, e deixa trilha e evento', async () => {
    const accountId = newId();
    const res = await call('POST', url, { role: 'owner', accountId, authTime: FRESH }, {});
    expect(res.statusCode).toBe(200);
    expect(res.json().rows).toBe(3);
    const lines = (res.json().csv as string).replace('\uFEFF', '').trim().split('\r\n');
    expect(lines[0]).toBe('nome;celular;e-mail;último atendimento;etiquetas');
    expect(lines).toContain('Ángela Souza;+5511988885555;angela@example.com;31/07/2026;vip, noiva');
    expect(lines).toContain(`"'=João ""Jô"" Silva";+5511977777777;;05/08/2026;`);

    const audits = await readAuditOutbox(spaces.tenant(tenant) as never, 'engagement');
    expect(audits.find((a) => a.action === 'consumer_base.export')).toMatchObject({ result: 'allowed', actor: { id: accountId } });
    const events = (await outboxOf(spaces, tenant)).filter((o) => o.env.event_type === 'engagement.customer_base.exported.v1');
    expect(events.map((e) => e.env.data)).toEqual([{ business_id: business, actor_id: accountId, rows: 3 }]);
  });
});

describe('desempenho (SC-007)', () => {
  it('10 mil clientes: lista, filtros e busca em até 2 segundos', async () => {
    const big = await env.provision();
    const bigBusiness = newId();
    const branch = uuidToBin(newId());
    const tdb = spaces.tenant(big);
    for (let batch = 0; batch < 10; batch += 1) {
      const ids = Array.from({ length: 1_000 }, () => uuidToBin(newId()));
      const visits = ids.flatMap((consumer_id, i) => [0, 1, 2].map((n) => ({ consumer_id, id: newId(), when: daysAgo(1 + ((i + n * 97) % 500)) })));
      await tdb
        .insertInto('engagement_appointment_ref')
        .values(
          visits.map((v) => ({
            appointment_id: uuidToBin(v.id), consumer_id: v.consumer_id, business_id: uuidToBin(bigBusiness), branch_id: branch, item_id: branch, professional_id: null,
            start_at: v.when, timezone: 'America/Sao_Paulo', state: 'CONCLUIDO', completed_at: v.when, last_event_at: v.when, origin: 'link',
          })),
        )
        .execute();
      await tdb.insertInto('engagement_records_payment').values(visits.map((v) => ({ payment_id: v.id, appointment_id: uuidToBin(v.id), amount_cents: 5_000n, refunded_cents: 0n, voided: false, paid_at: v.when }))).execute();
      await tdb.insertInto('engagement_records_contact').values(ids.map((consumer_id, i) => ({ consumer_id, display_name: `Cliente ${batch}-${i}`, display_name_norm: `cliente ${batch}-${i}`, phone_masked: null, synced_at: NOW }))).execute();
    }
    const bigApp = await recordsApp(spaces, { ports: recordsPorts(new Map(), new Map([[big, bigBusiness]])), now: () => NOW });
    try {
      for (const query of ['', `?last_visit_before=${daysAgo(90).toISOString()}`, '?min_spend_12m_cents=10000&min_visits_12m=2', '?q=cliente+7']) {
        const start = performance.now();
        const res = await bigApp.inject({ method: 'GET', url: `/v1/tenant/consumers${query}`, headers: teamHeaders(big, owner) });
        const took = performance.now() - start;
        expect(res.json().total).toBeGreaterThan(500);
        expect(took, query).toBeLessThan(2_000);
      }
    } finally {
      await bigApp.close();
    }
  }, 120_000);
});
