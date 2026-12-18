import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { money } from '@koovela/platform-money';
import { FakePaymentProvider } from '@koovela/platform-payments';
import {
  ACTOR_HEADER,
  BRANCH_SCOPE_HEADER,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
  TENANT_HEADER,
} from '@koovela/platform-tenancy';
import {
  CloseReconciliationIssueResponse,
  FinanceSummaryResponse,
  ListReconciliationIssuesResponse,
  MonthlyMetricsResponse,
} from '@koovela/sdk/zod/payments';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as up0001 } from '../../migrations/0001_tenant.ts';
import { up as up0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as up0006 } from '../../migrations/0006_checkout_tenant.ts';
import { up as up0008 } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as up0009 } from '../../migrations/0009_on_site_and_payment_requests.ts';
import { up as up0010 } from '../../migrations/0010_us6_refunds_chargebacks.ts';
import { up as up0014 } from '../../migrations/0014_payment_appointment_ref.ts';
import { up as up0015 } from '../../migrations/0015_payment_branch.ts';
import { up as up0016 } from '../../migrations/0016_reconciliation_issue_details.ts';
import { monthlyMetrics } from '../finance/metrics.ts';
import { registerFinanceRoutes } from '../http/finance.ts';
import { reconciliationDailyJob } from './job.ts';
import { runReconciliation } from './run.ts';

/**
 * US7 da 012 (T047/T048): conciliação diária com divergências injetadas, fila e fechamento só com
 * justificativa (REQ-PAG-072, SC-005); resumo financeiro por meio e filial com escopo do Gerente
 * (REQ-PAG-070/071); métricas mensais (REQ-PAG-073).
 */
const GW = 'gw-finance';
const SVC = 'svc-payments';
const TENANT = '01900000-0000-7000-8000-0000000000f1';
const BRANCH_A = '01900000-0000-7000-8000-0000000000a1';
const BRANCH_B = '01900000-0000-7000-8000-0000000000b1';
const DAY = '2026-12-10';
const AT = new Date(`${DAY}T13:00:00.000Z`);

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;
let app: FastifyInstance;
const provider = new FakePaymentProvider();

const id26 = () => randomUUID().replace(/-/g, '').slice(0, 26);

async function payment(p: {
  method: 'pix' | 'credit_card' | 'cash';
  amount: bigint;
  fee?: bigint;
  branch: string;
  ref?: string;
  kind?: string;
}): Promise<string> {
  const id = id26();
  const appointmentRef = randomUUID();
  appointmentRefs.push(appointmentRef);
  await db
    .insertInto('payments_payment')
    .values({
      id,
      appointment_ref: appointmentRef,
      kind: p.kind ?? 'full',
      method: p.method,
      state: 'approved',
      amount_cents: p.amount.toString(),
      psp_fee_cents: (p.fee ?? 0n).toString(),
      idempotency_key: `k-${id}`,
      psp_payment_ref: p.ref ?? null,
      consumer_id: randomUUID(),
      branch_id: p.branch,
      created_at: AT,
    })
    .execute();
  return id;
}

function staff(roles: string, scope?: string) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW,
    [TENANT_HEADER]: TENANT,
    [ROLES_HEADER]: roles,
    ...(scope ? { [BRANCH_SCOPE_HEADER]: scope } : {}),
    [ACTOR_HEADER]: encodeActor({
      kind: 'staff',
      subject_id: randomUUID(),
      tenant_id: TENANT,
      auth_time: Math.floor(Date.now() / 1000),
      session_id: randomUUID(),
    }),
  };
}

const financeOps = {
  [GATEWAY_TOKEN_HEADER]: GW,
  [ROLES_HEADER]: 'finance_ops',
  [ACTOR_HEADER]: encodeActor({
    kind: 'platform_admin',
    subject_id: randomUUID(),
    auth_time: Math.floor(Date.now() / 1000),
    session_id: randomUUID(),
  }),
};

let p1: string;
const appointmentRefs: string[] = [];
// Agenda falsa: os dois primeiros agendamentos pagos estão concluídos; os demais, ainda confirmados.
const scheduling = {
  async getAppointmentStates(_tenantId: string, ids: readonly string[]) {
    return new Map(
      ids.map((id) => [id, appointmentRefs.indexOf(id) < 2 ? 'CONCLUIDO' : 'CONFIRMADO']),
    );
  },
};

beforeAll(async () => {
  mysql = await startMysql();
  const conn = {
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  };
  const root = openMigrationDb(conn);
  await sql`CREATE DATABASE IF NOT EXISTS us7_tenant`.execute(root);
  await root.destroy();
  db = openMigrationDb({ ...conn, database: 'us7_tenant' } as never) as never;
  await sql`USE us7_tenant`.execute(db);
  for (const up of [up0001, up0004, up0006, up0008, up0009, up0010, up0014, up0015, up0016])
    await up(db);

  // Pagamentos do dia: cartão (taxa do PSP divergente), Pix em dia, dinheiro no local e um cartão que o PSP não tem.
  p1 = await payment({
    method: 'credit_card',
    amount: 10_000n,
    fee: 300n,
    branch: BRANCH_A,
    ref: 'psp_x1',
  });
  await payment({ method: 'pix', amount: 5_000n, branch: BRANCH_B, ref: 'psp_x2' });
  await payment({ method: 'cash', amount: 2_000n, branch: BRANCH_A, kind: 'onsite' });
  await payment({ method: 'credit_card', amount: 1_500n, branch: BRANCH_B, ref: 'psp_x4' });

  // Split e livro do cartão: Koovela 500; estabelecimento a receber 9.200 (10.000 − 300 − 500).
  const splitId = id26();
  await db
    .insertInto('payments_split')
    .values({ id: splitId, payment_id: p1, fee_config_version_id: id26(), net_cents: '9200' })
    .execute();
  await db
    .insertInto('payments_split_part')
    .values([
      { id: id26(), split_id: splitId, party: 'koovela', amount_cents: '500', status: 'settled' },
      { id: id26(), split_id: splitId, party: 'merchant', amount_cents: '9200', status: 'settled' },
    ])
    .execute();
  const journalId = id26();
  await db
    .insertInto('payments_journal')
    .values({ id: journalId, kind: 'payment_approved', reference_id: p1 })
    .execute();
  await db
    .insertInto('payments_posting')
    .values([
      { id: id26(), journal_id: journalId, account_code: 'psp_receivable', amount_cents: '9700' },
      {
        id: id26(),
        journal_id: journalId,
        account_code: 'koovela_fee_revenue',
        amount_cents: '-500',
      },
      {
        id: id26(),
        journal_id: journalId,
        account_code: 'merchant_payable',
        amount_cents: '-9200',
      },
    ])
    .execute();
  await db
    .insertInto('payments_refund')
    .values({
      id: id26(),
      payment_id: p1,
      origin: 'manual',
      state: 'settled',
      amount_cents: '1000',
      psp_refund_ref: null,
      created_at: AT,
    })
    .execute();

  // Extrato do PSP: x1 com taxa 350 (prevista 300), x2 em dia, x9 sem registro local e um chargeback desconhecido.
  provider.putStatementEntry({
    kind: 'payment',
    pspRef: 'psp_x1',
    amountCents: money(10_000n),
    feeCents: money(350n),
    occurredAt: AT,
  });
  provider.putStatementEntry({
    kind: 'payment',
    pspRef: 'psp_x2',
    amountCents: money(5_000n),
    occurredAt: AT,
  });
  provider.putStatementEntry({
    kind: 'payment',
    pspRef: 'psp_x9',
    amountCents: money(700n),
    occurredAt: AT,
  });
  provider.putStatementEntry({
    kind: 'chargeback',
    pspRef: 'psp_cb1',
    pspPaymentRef: 'psp_x2',
    amountCents: money(5_000n),
    occurredAt: AT,
  });

  app = Fastify();
  registerFinanceRoutes(app, {
    tenantDb: () => db,
    gatewayToken: () => GW,
    serviceToken: () => SVC,
    scheduling,
  });
  await app.ready();
}, 180_000);

afterAll(async () => {
  await app?.close();
  await db?.destroy();
  await mysql?.stop();
});

describe('conciliação diária (T051)', () => {
  it('abre uma divergência por diferença, alerta pelo outbox e não duplica ao rodar de novo', async () => {
    const r = await runReconciliation(db, provider, {
      tenantId: TENANT,
      runDate: DAY,
      now: new Date(`${DAY}T23:59:00Z`),
    });
    expect(r).toMatchObject({ issues: 4, alreadyDone: false });

    const issues = await db
      .selectFrom('payments_reconciliation_issue')
      .select(['kind', 'issue_key', 'expected_cents', 'actual_cents'])
      .execute();
    expect(issues.map((i) => i.issue_key).sort()).toEqual([
      'chargeback_missing_locally:psp_cb1',
      'fee_mismatch:psp_x1',
      'missing_in_psp:psp_x4',
      'missing_locally:psp_x9',
    ]);
    const fee = issues.find((i) => i.kind === 'fee_mismatch')!;
    expect([Number(fee.expected_cents), Number(fee.actual_cents)]).toEqual([300, 350]);

    const events = await db
      .selectFrom('payments_outbox')
      .select('event_type')
      .where('event_type', '=', 'payments.reconciliation.mismatch.v1')
      .execute();
    expect(events).toHaveLength(4);

    const again = await runReconciliation(db, provider, { tenantId: TENANT, runDate: DAY });
    expect(again).toMatchObject({ alreadyDone: true, issues: 4 });
    expect(
      await db.selectFrom('payments_reconciliation_issue').select('id').execute(),
    ).toHaveLength(4);
  });

  it('sem PSP real configurado, a rodada diária não acontece', async () => {
    const job = reconciliationDailyJob({ tenantDb: () => db });
    expect(await job.run(db as never)).toBe(0);
  });

  it('a fila é só do Financeiro/Ops e a divergência só fecha com justificativa, uma vez, com auditoria', async () => {
    const forbidden = await app.inject({
      method: 'GET',
      url: `/v1/admin/payments/reconciliation/issues?tenant_id=${TENANT}`,
      headers: staff('owner'),
    });
    expect(forbidden.statusCode).toBe(403);

    const list = await app.inject({
      method: 'GET',
      url: `/v1/admin/payments/reconciliation/issues?tenant_id=${TENANT}`,
      headers: financeOps,
    });
    expect(list.statusCode, list.body).toBe(200);
    expect(ListReconciliationIssuesResponse.safeParse(list.json()).success).toBe(true);
    const items = list.json().items as {
      issue_id: string;
      kind: string;
      state: string;
      refs: Record<string, string>;
    }[];
    expect(items).toHaveLength(4);
    const target = items.find((i) => i.kind === 'fee_mismatch')!;
    expect(target.refs.psp_payment_ref).toBe('psp_x1');

    const url = `/v1/admin/payments/reconciliation/issues/${target.issue_id}/close?tenant_id=${TENANT}`;
    expect(
      (await app.inject({ method: 'POST', url, headers: financeOps, payload: {} })).statusCode,
    ).toBe(422);
    expect(
      (
        await app.inject({
          method: 'POST',
          url,
          headers: financeOps,
          payload: { justification: 'curta' },
        })
      ).statusCode,
    ).toBe(422);
    const ok = await app.inject({
      method: 'POST',
      url,
      headers: financeOps,
      payload: {
        justification: 'Taxa promocional do PSP no dia, confirmada com o gerente de conta.',
      },
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(CloseReconciliationIssueResponse.safeParse(ok.json()).success).toBe(true);
    expect(ok.json()).toMatchObject({
      state: 'closed',
      justification: expect.stringContaining('Taxa promocional'),
    });
    const twice = await app.inject({
      method: 'POST',
      url,
      headers: financeOps,
      payload: { justification: 'Tentando fechar de novo a mesma.' },
    });
    expect(twice.statusCode).toBe(409);

    const audit = await db
      .selectFrom('payments_outbox')
      .select(['payload'])
      .where('event_type', '=', 'audit.record.appended.v1')
      .execute();
    expect(JSON.stringify(audit)).toContain('payments.reconciliation.close');

    const open = await app.inject({
      method: 'GET',
      url: `/v1/admin/payments/reconciliation/issues?tenant_id=${TENANT}`,
      headers: financeOps,
    });
    expect(open.json().items).toHaveLength(3);
  });
});

describe('financeiro do estabelecimento (T049, T050)', () => {
  const summaryUrl = `/v1/tenant/finance/summary?from=${DAY}&to=${DAY}`;

  it('Proprietário vê recebido, a receber, taxas e estornos por meio e filial, com o split', async () => {
    const res = await app.inject({ method: 'GET', url: summaryUrl, headers: staff('owner') });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(FinanceSummaryResponse.safeParse(body).success).toBe(true);
    expect(body.totals).toEqual({
      received_cents: 18_500,
      to_receive_cents: 9_200,
      psp_fees_cents: 300,
      koovela_fees_cents: 500,
      refunds_cents: 1_000,
      chargebacks_cents: 0,
      payments: 4,
    });
    expect(body.by_method.find((m: { method: string }) => m.method === 'cash')).toMatchObject({
      received_cents: 2_000,
    });
    expect(
      body.by_branch.find((b: { branch_id: string }) => b.branch_id === BRANCH_A),
    ).toMatchObject({ received_cents: 12_000, refunds_cents: 1_000 });
    const card = body.payments.find((p: { payment_id: string }) => p.payment_id === p1);
    expect(card.split).toEqual([
      { party: 'koovela', amount_cents: 500, status: 'settled' },
      { party: 'merchant', amount_cents: 9_200, status: 'settled' },
    ]);
  });

  it('Gerente vê só a própria filial e não consulta outra (REQ-PAG-071)', async () => {
    const mine = await app.inject({
      method: 'GET',
      url: summaryUrl,
      headers: staff('manager', BRANCH_A),
    });
    expect(mine.statusCode, mine.body).toBe(200);
    expect(mine.json().totals).toMatchObject({ received_cents: 12_000, payments: 2 });
    expect(mine.json().by_branch.map((b: { branch_id: string }) => b.branch_id)).toEqual([
      BRANCH_A,
    ]);

    const other = await app.inject({
      method: 'GET',
      url: `${summaryUrl}&branch_id=${BRANCH_B}`,
      headers: staff('manager', BRANCH_A),
    });
    expect(other.statusCode).toBe(403);
    expect(
      (await app.inject({ method: 'GET', url: summaryUrl, headers: staff('receptionist') }))
        .statusCode,
    ).toBe(403);
  });

  it('exporta a planilha', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `${summaryUrl}&format=xlsx`,
      headers: staff('owner'),
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    expect(res.rawPayload.subarray(0, 2).toString()).toBe('PK');
  });

  it('métricas mensais pela rota interna (REQ-PAG-073)', async () => {
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/internal/payments/metrics?month=2026-12',
          headers: { [TENANT_HEADER]: TENANT },
        })
      ).statusCode,
    ).toBe(401);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/internal/payments/metrics?month=2026-12',
      headers: { authorization: `Bearer ${SVC}`, [TENANT_HEADER]: TENANT },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(MonthlyMetricsResponse.safeParse(res.json()).success).toBe(true);
    expect(res.json()).toEqual({
      month: '2026-12',
      gmv_cents: 18_500,
      online_gmv_cents: 16_500,
      koovela_fees_cents: 500,
      effective_take_rate_bps: 303,
      psp_fees_cents: 300,
      paid_appointments: 4,
      completed_paid_appointments: 2,
    });
    // Sem a agenda ligada, a contagem de concluídos fica em aberto (null) e o resto não muda.
    expect(await monthlyMetrics(db, '2026-12')).toMatchObject({
      paid_appointments: 4,
      completed_paid_appointments: null,
    });
  });
});
