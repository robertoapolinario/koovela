import {
  ACTOR_HEADER,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
} from '@koovela/platform-tenancy';
import { FakePaymentProvider } from '@koovela/platform-payments';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerRefundRoutes } from './refunds.ts';

const GW = 'gw-secret';
const TENANT_ID = '01900000-0000-7000-8000-000000000001';
const OTHER_TENANT_ID = '01900000-0000-7000-8000-000000000002';
const OWNER_ID = '01900000-0000-7000-8000-000000000010';
const FINANCE_OPS_ID = '01900000-0000-7000-8000-000000000012';
const STAFF_ID = '01900000-0000-7000-8000-000000000013';
const CONSUMER_ID = '01900000-0000-7000-8000-000000000020';
const SUPPORT_ID = '01900000-0000-7000-8000-000000000030';
const SESSION_ID = '01900000-0000-7000-8000-000000000011';
const PAYMENT_ID = 'pay_000001_0000001_0000001';
const APPT_ID = 'apt_000001_0000001_0000001';
const NOW = new Date('2026-12-17T12:00:00.000Z');
const NOW_SEC = Math.floor(NOW.getTime() / 1000);

function makeHeaders(opts: {
  readonly kind: 'staff' | 'consumer' | 'platform_admin' | 'support';
  readonly subjectId: string;
  readonly roles: string;
  readonly tenantId?: string | undefined;
  readonly headerTenantId?: string | undefined;
  readonly authTime?: number;
  readonly supportSessionId?: string | undefined;
  readonly gatewayToken?: string | undefined;
}) {
  const actor = encodeActor({
    kind: opts.kind,
    subject_id: opts.subjectId,
    session_id: SESSION_ID,
    auth_time: opts.authTime ?? NOW_SEC,
    ...(opts.tenantId ? { tenant_id: opts.tenantId } : {}),
    ...(opts.supportSessionId ? { support_session_id: opts.supportSessionId } : {}),
  });
  return {
    ...(opts.gatewayToken !== undefined ? { [GATEWAY_TOKEN_HEADER]: opts.gatewayToken } : { [GATEWAY_TOKEN_HEADER]: GW }),
    ...(opts.headerTenantId ? { 'x-tenant-id': opts.headerTenantId } : {}),
    [ACTOR_HEADER]: actor,
    [ROLES_HEADER]: opts.roles,
    'x-request-id': '01900000-0000-7000-8000-000000000040',
    'x-correlation-id': '01900000-0000-7000-8000-000000000041',
  };
}

const OWNER_HEADERS = makeHeaders({
  kind: 'staff',
  subjectId: OWNER_ID,
  roles: 'owner',
  tenantId: TENANT_ID,
  headerTenantId: TENANT_ID,
});

const FINANCE_OPS_HEADERS_NO_TENANT = makeHeaders({
  kind: 'platform_admin',
  subjectId: FINANCE_OPS_ID,
  roles: 'finance_ops',
});

interface FakeState {
  payments: Array<Record<string, unknown>>;
  refunds: Array<Record<string, unknown>>;
  splits: Array<Record<string, unknown>>;
  splitParts: Array<Record<string, unknown>>;
  journals: Array<Record<string, unknown>>;
  postings: Array<Record<string, unknown>>;
  payoutDebts: Array<Record<string, unknown>>;
  outbox: Array<Record<string, unknown>>;
  chargebacks: Array<Record<string, unknown>>;
}

function makeFakeDb(initial?: Partial<FakeState>) {
  const state: FakeState = {
    payments: [...(initial?.payments ?? [])],
    refunds: [...(initial?.refunds ?? [])],
    splits: [...(initial?.splits ?? [])],
    splitParts: [...(initial?.splitParts ?? [])],
    journals: [...(initial?.journals ?? [])],
    postings: [...(initial?.postings ?? [])],
    payoutDebts: [...(initial?.payoutDebts ?? [])],
    outbox: [...(initial?.outbox ?? [])],
    chargebacks: [...(initial?.chargebacks ?? [])],
  };

  const tableRows = (table: string): Array<Record<string, unknown>> => {
    switch (table) {
      case 'payments_payment':
        return state.payments;
      case 'payments_refund':
        return state.refunds;
      case 'payments_split':
        return state.splits;
      case 'payments_split_part':
        return state.splitParts;
      case 'payments_journal':
        return state.journals;
      case 'payments_posting':
        return state.postings;
      case 'payments_payout_debt':
        return state.payoutDebts;
      case 'payments_outbox':
        return state.outbox;
      case 'payments_chargeback':
        return state.chargebacks;
      default:
        return [];
    }
  };

  const matches = (row: Record<string, unknown>, filters: Array<{ col: string; op: string; val: unknown }>) =>
    filters.every((f) => {
      const v = row[f.col];
      if (f.op === '=') return v === f.val;
      if (f.op === 'in' && Array.isArray(f.val)) return f.val.includes(v);
      if (f.op === 'is' && f.val === null) return v === null || v === undefined;
      if (f.op === 'is not' && f.val === null) return v !== null && v !== undefined;
      return true;
    });

  const makeSelect = (table: string) => {
    const filters: Array<{ col: string; op: string; val: unknown }> = [];
    const builder = {
      select: () => builder,
      selectAll: () => builder,
      where: (col: string, op: string, val: unknown) => {
        filters.push({ col, op, val });
        return builder;
      },
      orderBy: () => builder,
      limit: () => builder,
      forUpdate: () => builder,
      execute: async () => tableRows(table).filter((r) => matches(r, filters)),
      executeTakeFirst: async () => tableRows(table).find((r) => matches(r, filters)),
      executeTakeFirstOrThrow: async () => {
        const found = tableRows(table).find((r) => matches(r, filters));
        if (!found) throw new Error(`Not found in ${table}`);
        return found;
      },
    };
    return builder;
  };

  const makeUpdate = (table: string) => ({
    set: (patch: Record<string, unknown>) => {
      const filters: Array<{ col: string; op: string; val: unknown }> = [];
      const builder = {
        where: (col: string, op: string, val: unknown) => {
          filters.push({ col, op, val });
          return builder;
        },
        execute: async () => {
          for (const row of tableRows(table)) {
            if (matches(row, filters)) Object.assign(row, patch);
          }
        },
      };
      return builder;
    },
  });

  const makeInsert = (table: string) => ({
    ignore: () => ({
      values: (row: Record<string, unknown> | Array<Record<string, unknown>>) => ({
        execute: async () => {
          const rows = Array.isArray(row) ? row : [row];
          tableRows(table).push(...rows);
        },
      }),
    }),
    values: (row: Record<string, unknown> | Array<Record<string, unknown>>) => ({
      execute: async () => {
        const rows = Array.isArray(row) ? row : [row];
        tableRows(table).push(...rows);
      },
    }),
  });

  const db = {
    state,
    selectFrom: makeSelect,
    insertInto: makeInsert,
    updateTable: makeUpdate,
    transaction: () => ({
      execute: async (fn: (trx: unknown) => Promise<unknown>) => fn(db),
    }),
  };

  return db;
}

function makeApprovedPaymentDb(overrides: Record<string, unknown> = {}, extra?: Partial<FakeState>) {
  return makeFakeDb({
    payments: [
      {
        id: PAYMENT_ID,
        appointment_id: APPT_ID,
        consumer_id: CONSUMER_ID,
        kind: 'deposit',
        method: 'pix',
        on_site_method: null,
        state: 'approved',
        amount_cents: '10000',
        psp_fee_cents: '400',
        currency: 'BRL',
        psp_payment_ref: `psp_${PAYMENT_ID}`,
        voided_at: null,
        ...overrides,
      },
    ],
    splits: extra?.splits ?? [
      {
        id: 'spl_000001_0000001_0000001',
        payment_id: PAYMENT_ID,
        fee_config_version_id: 'fcv_000001_0000001_0000001',
        net_cents: '9600',
      },
    ],
    splitParts: extra?.splitParts ?? [
      {
        id: 'spp_000001_0000001_0000001',
        split_id: 'spl_000001_0000001_0000001',
        party: 'koovela_take',
        payee_id: null,
        amount_cents: '1000',
        status: 'settled',
      },
      {
        id: 'spp_000002_0000001_0000001',
        split_id: 'spl_000001_0000001_0000001',
        party: 'business',
        payee_id: 'pay_biz001_0000001_0000001',
        amount_cents: '8600',
        status: 'pending_payee',
      },
    ],
    ...extra,
  });
}

describe('refunds & chargebacks HTTP contract (T042)', () => {
  it('POST /v1/tenant/payments/:payment_id/refunds: 401 sem credenciais válidas e 403 para papéis não autorizados e support_session', async () => {
    const db = makeApprovedPaymentDb();
    const app = Fastify();
    registerRefundRoutes(app, {
      tenantDb: () => db as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
      now: () => NOW,
    });

    const validPayload = {
      amount: { amount_cents: 2000, currency: 'BRL' },
      reason: 'Cliente solicitou estorno parcial',
    };

    const rNoGw = await app.inject({
      method: 'POST',
      url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
      headers: { ...OWNER_HEADERS, [GATEWAY_TOKEN_HEADER]: 'wrong-gw', 'idempotency-key': 'idem-401-1' },
      payload: validPayload,
    });
    expect(rNoGw.statusCode).toBe(401);

    const rMismatchTenant = await app.inject({
      method: 'POST',
      url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
      headers: {
        ...makeHeaders({
          kind: 'staff',
          subjectId: OWNER_ID,
          roles: 'owner',
          tenantId: OTHER_TENANT_ID,
          headerTenantId: TENANT_ID,
        }),
        'idempotency-key': 'idem-401-2',
      },
      payload: validPayload,
    });
    expect(rMismatchTenant.statusCode).toBe(401);

    const forbiddenCases = [
      makeHeaders({ kind: 'staff', subjectId: STAFF_ID, roles: 'receptionist', tenantId: TENANT_ID, headerTenantId: TENANT_ID }),
      makeHeaders({ kind: 'consumer', subjectId: CONSUMER_ID, roles: 'consumer', tenantId: TENANT_ID, headerTenantId: TENANT_ID }),
      makeHeaders({
        kind: 'support',
        subjectId: SUPPORT_ID,
        roles: 'support',
        tenantId: TENANT_ID,
        headerTenantId: TENANT_ID,
        supportSessionId: '01900000-0000-7000-8000-000000000090',
      }),
      makeHeaders({
        kind: 'staff',
        subjectId: OWNER_ID,
        roles: 'owner',
        tenantId: TENANT_ID,
        headerTenantId: TENANT_ID,
        supportSessionId: '01900000-0000-7000-8000-000000000091',
      }),
    ];

    for (const [idx, headers] of forbiddenCases.entries()) {
      const r403 = await app.inject({
        method: 'POST',
        url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
        headers: { ...headers, 'idempotency-key': `idem-403-${idx}` },
        payload: validPayload,
      });
      expect(r403.statusCode, `forbidden case ${idx}: ${r403.body}`).toBe(403);
    }
  });

  it('POST /v1/tenant/payments/:payment_id/refunds: exige step-up MFA (actor.auth_time <= 300s)', async () => {
    const db = makeApprovedPaymentDb();
    const app = Fastify();
    registerRefundRoutes(app, {
      tenantDb: () => db as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
      now: () => NOW,
    });

    const staleHeaders = makeHeaders({
      kind: 'staff',
      subjectId: OWNER_ID,
      roles: 'owner',
      tenantId: TENANT_ID,
      headerTenantId: TENANT_ID,
      authTime: NOW_SEC - 301,
    });

    const rStale = await app.inject({
      method: 'POST',
      url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
      headers: { ...staleHeaders, 'idempotency-key': 'idem-stepup-stale' },
      payload: { amount: { amount_cents: 2000, currency: 'BRL' }, reason: 'Cancelamento manual aprovado' },
    });
    expect(rStale.statusCode, rStale.body).toBe(403);
    expect(rStale.json().code).toBe('identity.step_up_required');

    const freshHeaders = makeHeaders({
      kind: 'staff',
      subjectId: OWNER_ID,
      roles: 'owner',
      tenantId: TENANT_ID,
      headerTenantId: TENANT_ID,
      authTime: NOW_SEC - 300,
    });

    const rFresh = await app.inject({
      method: 'POST',
      url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
      headers: { ...freshHeaders, 'idempotency-key': 'idem-stepup-ok' },
      payload: { amount: { amount_cents: 2000, currency: 'BRL' }, reason: 'Cancelamento manual aprovado' },
    });
    expect(rFresh.statusCode, rFresh.body).toBe(201);
    expect(rFresh.json().state).toBe('settled');
  });

  it('POST /v1/tenant/payments/:payment_id/refunds: 422 sem Idempotency-Key ou com body inválido, e 404 se pagamento inexistente', async () => {
    const emptyDb = makeFakeDb();
    const app = Fastify();
    registerRefundRoutes(app, {
      tenantDb: () => emptyDb as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
      now: () => NOW,
    });

    const rNoIdem = await app.inject({
      method: 'POST',
      url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
      headers: OWNER_HEADERS,
      payload: { amount: { amount_cents: 1000, currency: 'BRL' }, reason: 'Motivo válido suficiente' },
    });
    expect(rNoIdem.statusCode).toBe(422);

    const rBlankIdem = await app.inject({
      method: 'POST',
      url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
      headers: { ...OWNER_HEADERS, 'idempotency-key': '   ' },
      payload: { amount: { amount_cents: 1000, currency: 'BRL' }, reason: 'Motivo válido suficiente' },
    });
    expect(rBlankIdem.statusCode).toBe(422);

    const invalidBodies = [
      { amount: { amount_cents: 0, currency: 'BRL' }, reason: 'Motivo válido' },
      { amount: { amount_cents: -500, currency: 'BRL' }, reason: 'Motivo válido' },
      { amount: { amount_cents: 1000, currency: 'USD' }, reason: 'Motivo válido' },
      { amount: { amount_cents: 1000, currency: 'BRL' }, reason: 'curt' },
      { amount: { amount_cents: 1000, currency: 'BRL' } },
    ];
    for (const [idx, payload] of invalidBodies.entries()) {
      const r422 = await app.inject({
        method: 'POST',
        url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
        headers: { ...OWNER_HEADERS, 'idempotency-key': `idem-invalid-${idx}` },
        payload,
      });
      expect(r422.statusCode, `invalid body ${idx}: ${r422.body}`).toBe(422);
    }

    const r404 = await app.inject({
      method: 'POST',
      url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
      headers: { ...OWNER_HEADERS, 'idempotency-key': 'idem-not-found' },
      payload: { amount: { amount_cents: 1000, currency: 'BRL' }, reason: 'Pagamento inexistente' },
    });
    expect(r404.statusCode, r404.body).toBe(404);
    expect(r404.json().code).toBe('payments.not_found');
  });

  it('POST /v1/tenant/payments/:payment_id/refunds: rejeita 422 ao exceder reembolsável, on_site, voided, zero-amount e estados não reembolsáveis', async () => {
    const dbWithPrior = makeApprovedPaymentDb(
      {},
      {
        refunds: [
          {
            id: 'ref_000001_0000001_0000001',
            payment_id: PAYMENT_ID,
            origin: 'manual',
            state: 'settled',
            amount_cents: '4000',
            idempotency_key: 'prior-1',
          },
          {
            id: 'ref_000002_0000001_0000001',
            payment_id: PAYMENT_ID,
            origin: 'manual',
            state: 'pending',
            amount_cents: '3000',
            idempotency_key: 'prior-2',
          },
        ],
      },
    );
    const appExceed = Fastify();
    registerRefundRoutes(appExceed, {
      tenantDb: () => dbWithPrior as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
      now: () => NOW,
    });

    const rExceed = await appExceed.inject({
      method: 'POST',
      url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
      headers: { ...OWNER_HEADERS, 'idempotency-key': 'idem-exceed' },
      payload: { amount: { amount_cents: 3001, currency: 'BRL' }, reason: 'Acima do saldo restante' },
    });
    expect(rExceed.statusCode, rExceed.body).toBe(422);
    expect(rExceed.json().code).toBe('payments.refund_exceeds_refundable');

    const nonRefundableFixtures: Array<{ label: string; overrides: Record<string, unknown> }> = [
      { label: 'on_site_cash_method', overrides: { method: 'on_site_cash', on_site_method: 'on_site_cash' } },
      { label: 'on_site_method_set', overrides: { method: 'pix', on_site_method: 'on_site_pix' } },
      { label: 'voided', overrides: { voided_at: new Date('2026-12-17T10:00:00.000Z') } },
      { label: 'zero_amount', overrides: { amount_cents: '0' } },
      { label: 'state_pending', overrides: { state: 'pending' } },
      { label: 'state_unknown', overrides: { state: 'unknown' } },
      { label: 'state_failed', overrides: { state: 'failed' } },
      { label: 'state_refused', overrides: { state: 'refused' } },
      { label: 'state_expired', overrides: { state: 'expired' } },
      { label: 'state_refunded', overrides: { state: 'refunded' } },
      { label: 'state_charged_back', overrides: { state: 'charged_back' } },
    ];

    for (const fixture of nonRefundableFixtures) {
      const dbBad = makeApprovedPaymentDb(fixture.overrides);
      const appBad = Fastify();
      registerRefundRoutes(appBad, {
        tenantDb: () => dbBad as never,
        provider: new FakePaymentProvider(),
        gatewayToken: () => GW,
        now: () => NOW,
      });

      const res = await appBad.inject({
        method: 'POST',
        url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
        headers: { ...OWNER_HEADERS, 'idempotency-key': `idem-${fixture.label}` },
        payload: { amount: { amount_cents: 1000, currency: 'BRL' }, reason: 'Tentativa inválida' },
      });
      expect(res.statusCode, `fixture ${fixture.label}: ${res.body}`).toBe(422);
    }
  });

  it('POST /v1/tenant/payments/:payment_id/refunds: 201 para owner e finance_ops (com tenant_id no body) + idempotência', async () => {
    const dbOwner = makeApprovedPaymentDb();
    const appOwner = Fastify();
    registerRefundRoutes(appOwner, {
      tenantDb: () => dbOwner as never,
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
      now: () => NOW,
    });

    const r201 = await appOwner.inject({
      method: 'POST',
      url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
      headers: { ...OWNER_HEADERS, 'idempotency-key': 'idem-owner-1' },
      payload: {
        amount: { amount_cents: 5000, currency: 'BRL' },
        reason: 'Acordo comercial com cliente',
      },
    });
    expect(r201.statusCode, r201.body).toBe(201);
    const body = r201.json();
    expect(typeof body.refund_id).toBe('string');
    expect(body.refund_id.length).toBeGreaterThan(0);
    expect(body.payment_id).toBe(PAYMENT_ID);
    expect(body.state).toBe('settled');
    expect(body.amount).toEqual({ amount_cents: 5000, currency: 'BRL' });
    expect(body.reason).toBe('Acordo comercial com cliente');
    expect(body.psp_refund_ref).toMatch(/^fake_ref_/);
    expect(Array.isArray(body.reversed_parts)).toBe(true);
    expect(body.reversed_parts.length).toBeGreaterThan(0);
    expect(typeof body.payout_debt_created).toBe('boolean');
    expect(body.already_refunded).toBe(false);

    const rReplay = await appOwner.inject({
      method: 'POST',
      url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
      headers: { ...OWNER_HEADERS, 'idempotency-key': 'idem-owner-1' },
      payload: {
        amount: { amount_cents: 5000, currency: 'BRL' },
        reason: 'Acordo comercial com cliente',
      },
    });
    expect([200, 201]).toContain(rReplay.statusCode);
    expect(rReplay.json().refund_id).toBe(body.refund_id);
    expect(rReplay.json().already_refunded).toBe(true);

    const seenTenants: string[] = [];
    const dbFin = makeApprovedPaymentDb();
    const appFin = Fastify();
    registerRefundRoutes(appFin, {
      tenantDb: (tid) => {
        seenTenants.push(tid);
        return dbFin as never;
      },
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
      now: () => NOW,
    });

    const rFin422 = await appFin.inject({
      method: 'POST',
      url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
      headers: { ...FINANCE_OPS_HEADERS_NO_TENANT, 'idempotency-key': 'idem-fin-missing-tid' },
      payload: {
        amount: { amount_cents: 3000, currency: 'BRL' },
        reason: 'Atuação operacional financeira',
      },
    });
    expect(rFin422.statusCode).toBe(422);

    const rFin201 = await appFin.inject({
      method: 'POST',
      url: `/v1/tenant/payments/${PAYMENT_ID}/refunds`,
      headers: { ...FINANCE_OPS_HEADERS_NO_TENANT, 'idempotency-key': 'idem-fin-ok' },
      payload: {
        tenant_id: TENANT_ID,
        amount: { amount_cents: 3000, currency: 'BRL' },
        reason: 'Atuação operacional financeira',
      },
    });
    expect(rFin201.statusCode, rFin201.body).toBe(201);
    expect(seenTenants).toEqual([TENANT_ID]);
    expect(rFin201.json().amount).toEqual({ amount_cents: 3000, currency: 'BRL' });
  });

  it('GET /v1/admin/payments/chargebacks: 401, 403, 422 e 200 com lista de chargebacks do tenant', async () => {
    const dueAt = '2026-12-24T23:59:59.000Z';
    const evidence = {
      checkin_at: '2026-12-15T14:00:00.000Z',
      checkout_at: '2026-12-15T15:00:00.000Z',
      policy_accepted_at: '2026-12-14T10:00:00.000Z',
      notification_refs: ['ntf_001', 'ntf_002'],
    };
    const db = makeFakeDb({
      chargebacks: [
        {
          id: 'chb_000001_0000001_0000001',
          payment_id: PAYMENT_ID,
          state: 'opened',
          amount_cents: '10000',
          psp_chargeback_ref: 'psp_cb_1',
          reason_code: 'fraudulent',
          due_at: new Date(dueAt),
          evidence,
          created_at: NOW,
        },
      ],
    });
    const requestedTenants: string[] = [];
    const app = Fastify();
    registerRefundRoutes(app, {
      tenantDb: (tid) => {
        requestedTenants.push(tid);
        return db as never;
      },
      provider: new FakePaymentProvider(),
      gatewayToken: () => GW,
      now: () => NOW,
    });

    const r401 = await app.inject({
      method: 'GET',
      url: `/v1/admin/payments/chargebacks?tenant_id=${TENANT_ID}`,
    });
    expect(r401.statusCode).toBe(401);

    const r403Owner = await app.inject({
      method: 'GET',
      url: `/v1/admin/payments/chargebacks?tenant_id=${TENANT_ID}`,
      headers: OWNER_HEADERS,
    });
    expect(r403Owner.statusCode).toBe(403);

    const r403Consumer = await app.inject({
      method: 'GET',
      url: `/v1/admin/payments/chargebacks?tenant_id=${TENANT_ID}`,
      headers: makeHeaders({ kind: 'consumer', subjectId: CONSUMER_ID, roles: 'consumer', tenantId: TENANT_ID, headerTenantId: TENANT_ID }),
    });
    expect(r403Consumer.statusCode).toBe(403);

    const r422Missing = await app.inject({
      method: 'GET',
      url: '/v1/admin/payments/chargebacks',
      headers: FINANCE_OPS_HEADERS_NO_TENANT,
    });
    expect(r422Missing.statusCode).toBe(422);

    const r422Invalid = await app.inject({
      method: 'GET',
      url: '/v1/admin/payments/chargebacks?tenant_id=not-a-uuid',
      headers: FINANCE_OPS_HEADERS_NO_TENANT,
    });
    expect(r422Invalid.statusCode).toBe(422);

    const r200 = await app.inject({
      method: 'GET',
      url: `/v1/admin/payments/chargebacks?tenant_id=${TENANT_ID}`,
      headers: FINANCE_OPS_HEADERS_NO_TENANT,
    });
    expect(r200.statusCode, r200.body).toBe(200);
    expect(requestedTenants).toEqual([TENANT_ID]);
    const items = r200.json().items;
    expect(items).toHaveLength(1);
    expect(items[0].payment_id).toBe(PAYMENT_ID);
    expect(items[0].state).toBe('opened');
    expect(items[0].reason_code).toBe('fraudulent');
    expect(new Date(items[0].due_at).toISOString()).toBe(dueAt);
    expect(items[0].evidence).toEqual(evidence);
  });
});
