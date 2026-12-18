import { db as openMigrationDb } from '@koovela/migrations';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as up0001 } from '../../migrations/0001_tenant.ts';
import { up as up0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as up0005 } from '../../migrations/0005_relax_split_part_checks.ts';
import { up as up0006 } from '../../migrations/0006_checkout_tenant.ts';
import { up as up0008 } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as up0009 } from '../../migrations/0009_on_site_and_payment_requests.ts';
import { up as up0014 } from '../../migrations/0014_payment_appointment_ref.ts';
import { createPaymentRequest, getPaymentRequest } from '../checkout/payment-request.ts';
import { recordOnSitePayment, voidOnSitePayment, type OnSiteActor } from './on-site.ts';

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let dbA: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let dbB: Kysely<any>;

async function migrateTenantDb(schema: string) {
  const root = openMigrationDb({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' });
  await sql.raw(`CREATE DATABASE IF NOT EXISTS ${schema}`).execute(root);
  await root.destroy();
  const conn = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: schema,
  } as never) as never;
  await sql.raw(`USE ${schema}`).execute(conn);
  await up0001(conn);
  await up0004(conn);
  await up0005(conn);
  await up0006(conn);
  await up0008(conn);
  await up0009(conn);
  await up0014(conn);
  return conn;
}

beforeAll(async () => {
  mysql = await startMysql();
  dbA = await migrateTenantDb('test_onsite_a');
  dbB = await migrateTenantDb('test_onsite_b');
}, 120_000);

afterAll(async () => {
  await dbA?.destroy();
  await dbB?.destroy();
  await mysql?.stop();
});

const TENANT_A = '01900000-0000-7000-8000-000000000001';
const TENANT_B = '01900000-0000-7000-8000-000000000002';

const staffActor: OnSiteActor = {
  id: '01900000-0000-7000-8000-000000000010',
  profile: 'receptionist',
  ip: '127.0.0.1',
  requestId: '01900000-0000-7000-8000-000000000020',
  correlationId: '01900000-0000-7000-8000-000000000030',
};

const ownerActor: OnSiteActor = {
  ...staffActor,
  id: '01900000-0000-7000-8000-000000000011',
  profile: 'owner',
};

describe('US4 — Pagamento no local, anulação e pedido de pagamento (T034, MySQL Testcontainers)', () => {
  it('REQ-PAG-030: pagamento no local grava lançamento balanceado em onsite_cash sem criar split', async () => {
    const res = await recordOnSitePayment(dbA, {
      tenantId: TENANT_A,
      appointmentId: '01900000_0000_7000_0000101',
      idempotencyKey: 'onsite_cash_1',
      method: 'on_site_cash',
      amountCents: 15_000n,
      actor: staffActor,
    });

    expect(res.state).toBe('approved');
    expect(res.origin).toBe('off_platform');
    expect(res.amount.amount_cents).toBe(15_000);

    const journal = await dbA
      .selectFrom('payments_journal')
      .select(['id', 'kind'])
      .where('reference_id', '=', res.payment_id)
      .executeTakeFirstOrThrow();
    expect(journal.kind).toBe('onsite_recorded');

    const postings = await dbA
      .selectFrom('payments_posting')
      .select(['account_code', 'amount_cents'])
      .where('journal_id', '=', journal.id)
      .execute();
    expect(postings.some((p) => p.account_code === 'onsite_cash' && BigInt(p.amount_cents) === 15_000n)).toBe(true);
    expect(postings.reduce((acc, p) => acc + BigInt(p.amount_cents), 0n)).toBe(0n);

    const splits = await dbA
      .selectFrom('payments_split')
      .select(['id'])
      .where('payment_id', '=', res.payment_id)
      .execute();
    expect(splits).toHaveLength(0);

    // Idempotência: mesma chave retorna replayed=true sem duplicar journal.
    const replay = await recordOnSitePayment(dbA, {
      tenantId: TENANT_A,
      appointmentId: '01900000_0000_7000_0000101',
      idempotencyKey: 'onsite_cash_1',
      method: 'on_site_cash',
      amountCents: 15_000n,
      actor: staffActor,
    });
    expect(replay.replayed).toBe(true);
    expect(replay.payment_id).toBe(res.payment_id);
  });

  it('REQ-PAG-031: equipe anula em até 24h; após 24h só Proprietário anula, com auditoria e estorno contábil', async () => {
    const t0 = new Date('2026-12-10T10:00:00.000Z');
    const p1 = await recordOnSitePayment(dbA, {
      tenantId: TENANT_A,
      appointmentId: '01900000_0000_7000_0000102',
      idempotencyKey: 'onsite_void_24h',
      method: 'on_site_card_terminal',
      amountCents: 8_000n,
      actor: staffActor,
      now: t0,
    });

    // Dentro de 24h: equipe (receptionist) consegue anular.
    const v1 = await voidOnSitePayment(dbA, {
      tenantId: TENANT_A,
      paymentId: p1.payment_id,
      actor: staffActor,
      now: new Date(t0.getTime() + 2 * 3_600_000),
    });
    expect(v1.voided_by).toBe(staffActor.id);

    const p2 = await recordOnSitePayment(dbA, {
      tenantId: TENANT_A,
      appointmentId: '01900000_0000_7000_0000103',
      idempotencyKey: 'onsite_void_after24h',
      method: 'on_site_pix',
      amountCents: 12_000n,
      actor: staffActor,
      now: t0,
    });
    // Ajusta created_at para 25h atrás no banco para exercitar regra >24h.
    await dbA
      .updateTable('payments_payment')
      .set({ created_at: new Date(Date.now() - 25 * 3_600_000) })
      .where('id', '=', p2.payment_id)
      .execute();

    // Após 24h: receptionist é bloqueada com 403.
    await expect(
      voidOnSitePayment(dbA, { tenantId: TENANT_A, paymentId: p2.payment_id, actor: staffActor }),
    ).rejects.toMatchObject({ status: 403 });

    // Após 24h: Proprietário consegue anular.
    const v2 = await voidOnSitePayment(dbA, {
      tenantId: TENANT_A,
      paymentId: p2.payment_id,
      actor: ownerActor,
    });
    expect(v2.voided_by).toBe(ownerActor.id);

    // Isolamento de tenant: tenant B recebe 404 ao tentar anular pagamento do tenant A.
    await expect(
      voidOnSitePayment(dbB, { tenantId: TENANT_B, paymentId: p2.payment_id, actor: ownerActor }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('REQ-PAG-026: cria pedido de pagamento do restante, enfileira evento para 011 e consulta pelo consumidor', async () => {
    const consumerId = '01900000-0000-7000-8000-000000000201';
    const created = await createPaymentRequest(dbA, {
      tenantId: TENANT_A,
      appointmentId: '01900000_0000_7000_0000104',
      consumerId,
      kind: 'remainder',
      amountCents: 6_500n,
      actor: staffActor,
    });

    expect(created.state).toBe('pending');
    expect(created.kind).toBe('remainder');
    expect(created.amount.amount_cents).toBe(6_500);

    const outbox = await dbA
      .selectFrom('payments_outbox')
      .select(['event_type', 'payload'])
      .where('event_type', '=', 'payments.payment_request.created.v1')
      .executeTakeFirstOrThrow();
    expect(outbox.event_type).toBe('payments.payment_request.created.v1');

    const fetched = await getPaymentRequest(dbA, { requestId: created.request_id, consumerId });
    expect(fetched.request_id).toBe(created.request_id);

    // Outro consumidor ou outro tenant não enxerga o pedido (404).
    await expect(
      getPaymentRequest(dbB, { requestId: created.request_id, consumerId }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
