import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { db as openMigrationDb } from '@koovela/migrations';
import { createLogger } from '@koovela/platform-logger';
import { FakePaymentProvider } from '@koovela/platform-payments';
import {
  ACTOR_HEADER,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
  TENANT_HEADER,
} from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import Fastify from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as up0001 } from '../../migrations/0001_tenant.ts';
import { up as up0002 } from '../../migrations/0002_saved_card.ts';
import { up as up0003 } from '../../migrations/0003_platform.ts';
import { up as up0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as up0005 } from '../../migrations/0005_relax_split_part_checks.ts';
import { up as up0006 } from '../../migrations/0006_checkout_tenant.ts';
import { up as up0007 } from '../../migrations/0007_saved_cards_and_attempts.ts';
import { up as up0008 } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as up0009 } from '../../migrations/0009_on_site_and_payment_requests.ts';
import { up as up0010 } from '../../migrations/0010_us6_refunds_chargebacks.ts';
import { up as up0011 } from '../../migrations/0011_drop_unused_balance_tables.ts';
import { up as up0012 } from '../../migrations/0012_balance_ledger.ts';
import { up as up0013 } from '../../migrations/0013_saved_card_consumer_ref.ts';
import { up as up0014 } from '../../migrations/0014_payment_appointment_ref.ts';
import { up as up0015 } from '../../migrations/0015_payment_branch.ts';
import { up as up0016 } from '../../migrations/0016_reconciliation_issue_details.ts';
import { up as up0017 } from '../../migrations/0017_payee_owner_id.ts';
import { up as up0018 } from '../../migrations/0018_payment_split_context.ts';
import { up as up0019 } from '../../migrations/0019_package_purchase.ts';
import { up as up0020 } from '../../migrations/0020_converge_expand.ts';
import { listSavedCards } from '../checkout/cards.ts';
import { payAppointment } from '../checkout/checkout.ts';
import { registerCheckoutRoutes } from '../http/checkout.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';

const TENANT_ID = '01900000-0000-7000-8000-0000000000d1';
const GW = 'gw-nocard-secret';
const RAW_PAN = '4111111111111111';
const RAW_CVV = 'cvv-ficticio-739';

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tenantDb: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let platformDb: Kysely<any>;
let businessId: string;

const actor = {
  id: '01900000-0000-7000-8000-000000000010',
  profile: 'owner' as const,
  ip: '127.0.0.1',
  requestId: '01900000-0000-7000-8000-000000000020',
  correlationId: '01900000-0000-7000-8000-000000000030',
};

beforeAll(async () => {
  mysql = await startMysql();
  const conn = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = openMigrationDb(conn);
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_nocard_tenant').execute(root);
  await sql.raw('CREATE DATABASE IF NOT EXISTS test_nocard_platform').execute(root);
  await root.destroy();

  tenantDb = openMigrationDb(conn, 'test_nocard_tenant', 5) as never;
  for (const up of [
    up0001,
    up0004,
    up0005,
    up0006,
    up0008,
    up0009,
    up0010,
    up0011,
    up0012,
    up0014,
    up0015,
    up0016,
    up0017,
    up0018,
    up0019,
    up0020,
  ]) {
    await up(tenantDb);
  }

  platformDb = openMigrationDb(conn, 'test_nocard_platform', 5) as never;
  for (const up of [up0002, up0003, up0007, up0013]) {
    await up(platformDb);
  }

  businessId = randomUUID();
  const provider = new FakePaymentProvider();
  const payee = await registerPayee(tenantDb, provider, {
    tenantId: TENANT_ID,
    level: 'business',
    ownerRef: businessId,
    holderKind: 'pj',
    holderName: 'Salão Sem Cartão LTDA',
    holderDocument: '12345678000199',
    bankAccount: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
    actor,
  });
  await applyPayeeWebhookState(tenantDb, {
    tenantId: TENANT_ID,
    pspRecipientRef: payee.psp_recipient_ref,
    state: 'active',
    correlationId: randomUUID(),
  });
}, 120_000);

afterAll(async () => {
  await tenantDb?.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function scanAllTables(db: Kysely<any>, schema: string): Promise<string> {
  const tables = await sql<{ name: string }>`
    SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${schema}
  `.execute(db);
  const chunks: string[] = [];
  for (const { name } of tables.rows) {
    const rows = await sql.raw(`SELECT * FROM \`${schema}\`.\`${name}\``).execute(db);
    chunks.push(
      JSON.stringify(rows.rows, (_k, v) =>
        typeof v === 'bigint' ? v.toString() : v instanceof Buffer ? v.toString('utf8') : v,
      ),
    );
  }
  return chunks.join('\n');
}

describe('T008/T084 — varredura real de zero PAN/CVV em todas as tabelas, outbox e logs (SC-007)', () => {
  it('rejeita PAN/CVV na borda e não persiste dado sensível de cartão em banco, outbox ou logs', async () => {
    const logLines: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(chunk.toString('utf8'));
        cb();
      },
    });
    const logger = createLogger({ service: 'payments-nocard-test', level: 'debug', destination: sink });

    const provider = new FakePaymentProvider();
    const consumerId = randomUUID();
    const appointmentId = randomUUID();

    // 1. Tokenized checkout + save card with all consents.
    const paid = await payAppointment(
      { tenantDb, platformDb, provider },
      {
        tenantId: TENANT_ID,
        appointmentId,
        businessId,
        consumerId,
        idempotencyKey: `idem_nocard_${randomUUID()}`,
        amountCents: 15_000n,
        method: 'card',
        cardToken: 'tok_test_card_1',
        saveCard: true,
        consentPurchase: true,
        consentFeeOnSavedCard: true,
        consentRecurring: true,
        cardMetadata: { brand: 'visa', last4: '4242', expMonth: 12, expYear: 2031 },
        correlationId: randomUUID(),
      },
    );
    expect(paid.state).toBe('approved');
    expect(paid.saved_card_id).toBeTruthy();

    // 2. Attempt sending PAN/CVV to HTTP endpoint -> MUST reject 422 before hitting business logic.
    const app = Fastify({ loggerInstance: logger });
    registerCheckoutRoutes(app as never, {
      tenantDb: () => tenantDb,
      platformDb,
      provider,
      gatewayToken: () => GW,
    });
    const rejected = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${randomUUID()}/payments`,
      headers: {
        [GATEWAY_TOKEN_HEADER]: GW,
        [TENANT_HEADER]: TENANT_ID,
        [ROLES_HEADER]: 'consumer',
        [ACTOR_HEADER]: encodeActor({
          kind: 'consumer',
          subject_id: consumerId,
          tenant_id: TENANT_ID,
          auth_time: Math.floor(Date.now() / 1000),
          session_id: randomUUID(),
        }),
        'idempotency-key': `idem_pan_${randomUUID()}`,
      },
      payload: {
        method: 'card',
        card_token: 'tok_ok',
        pan: RAW_PAN,
        cvv: RAW_CVV,
      },
    });
    expect(rejected.statusCode).toBe(422);
    await app.close();

    // 3. Scan EVERY table in tenant & platform schemas.
    const tenantDump = await scanAllTables(tenantDb, 'test_nocard_tenant');
    const platformDump = await scanAllTables(platformDb, 'test_nocard_platform');
    const outboxRows = await tenantDb
      .selectFrom('payments_outbox')
      .select(['event_type', 'payload'])
      .execute();
    const outboxDump = JSON.stringify(outboxRows);
    const logsDump = logLines.join('\n');

    for (const [surface, content] of [
      ['tenant tables', tenantDump],
      ['platform tables', platformDump],
      ['payments_outbox', outboxDump],
      ['logs', logsDump],
    ] as const) {
      expect(content, `${surface} leaked PAN`).not.toContain(RAW_PAN);
      expect(content, `${surface} leaked CVV`).not.toContain(RAW_CVV);
      expect(content, `${surface} leaked "cvv" key`).not.toMatch(/"cvv"/i);
      expect(content, `${surface} leaked "pan" key`).not.toMatch(/"pan"/i);
    }

    // 4. listSavedCards must never leak `psp_card_token` or `tok_test_card_1`.
    const cards = await listSavedCards(platformDb, consumerId);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.last4).toBe('4242');
    expect(cards[0]!.consent_recurring_at).not.toBeNull();
    expect(JSON.stringify(cards)).not.toContain('tok_test_card_1');
    expect(JSON.stringify(cards)).not.toContain('psp_card_token');
  });
});
