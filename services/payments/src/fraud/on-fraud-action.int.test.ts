import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as upTenant0001 } from '../../migrations/0001_tenant.ts';
import { up as upPlatform0002 } from '../../migrations/0002_saved_card.ts';
import { up as upTenant0004 } from '../../migrations/0004_outbox_columns.ts';
import { up as upTenant0005 } from '../../migrations/0006_checkout_tenant.ts';
import { up as upPlatform0006 } from '../../migrations/0007_saved_cards_and_attempts.ts';
import { up as upTenant0007 } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as upPayeeOwnerId } from '../../migrations/0017_payee_owner_id.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';
import { handleFraudActionChanged } from './on-fraud-action.ts';

const TENANT_ID = '01900000-0000-7000-8000-000000000021';
const BIZ_ID = 'biz_frd001_0000001_0000001';
const CARD_ID = 'crd_frd001_0000001_0000001';

const actor = {
  id: '01900000-0000-7000-8000-000000000010',
  profile: 'owner' as const,
  ip: '127.0.0.1',
  requestId: '01900000-0000-7000-8000-000000000020',
  correlationId: '01900000-0000-7000-8000-000000000030',
};

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tenantDb: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let platformDb: Kysely<any>;
let payeeId: string;

beforeAll(async () => {
  mysql = await startMysql();
  const root = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  });
  await sql`CREATE DATABASE IF NOT EXISTS test_fraud_tenant`.execute(root);
  await sql`CREATE DATABASE IF NOT EXISTS test_fraud_platform`.execute(root);
  await root.destroy();

  tenantDb = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: 'test_fraud_tenant',
  } as never) as never;
  await sql`USE test_fraud_tenant`.execute(tenantDb);
  await upTenant0001(tenantDb);
  await upTenant0004(tenantDb);
  await upTenant0005(tenantDb);
  await upTenant0007(tenantDb);
  await upPayeeOwnerId(tenantDb);

  platformDb = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: 'test_fraud_platform',
  } as never) as never;
  await sql`USE test_fraud_platform`.execute(platformDb);
  await upPlatform0002(platformDb);
  await upPlatform0006(platformDb);

  const provider = new FakePaymentProvider();
  const reg = await registerPayee(tenantDb, provider, {
    tenantId: TENANT_ID,
    level: 'business',
    ownerRef: BIZ_ID,
    holderKind: 'pj',
    holderName: 'Salão Antifraude LTDA',
    holderDocument: '12345678000199',
    bankAccount: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
    actor,
  });
  payeeId = reg.payee_id;
  await applyPayeeWebhookState(tenantDb, {
    tenantId: TENANT_ID,
    pspRecipientRef: reg.psp_recipient_ref,
    state: 'active',
    correlationId: randomUUID(),
  });

  await platformDb
    .insertInto('payments_saved_card')
    .values({
      id: CARD_ID,
      consumer_id: 'con_frd001_0000001_0000001',
      psp_card_token: 'tok_fraud_card_1',
      brand: 'visa',
      last4: '4242',
      exp_month: 12,
      exp_year: 2030,
      consent_purchase_at: new Date(),
    })
    .execute();
}, 120_000);

afterAll(async () => {
  await tenantDb?.destroy();
  await platformDb?.destroy();
  await mysql?.stop();
});

describe('US2 — Consumo de backoffice.fraud_action.changed (T067)', () => {
  it('hold_payouts coloca payments_payee em payouts_held e reverted/expired restaura active', async () => {
    const held = await handleFraudActionChanged(
      { tenantDb },
      {
        action_id: 'act-1',
        action_type: 'hold_payouts',
        status: 'active',
        target_id: payeeId,
        reason: 'chargeback_spike',
      },
    );
    expect(held.applied).toBe(true);

    const rowHeld = await tenantDb
      .selectFrom('payments_payee')
      .select(['state'])
      .where('id', '=', payeeId)
      .executeTakeFirstOrThrow();
    expect(rowHeld.state).toBe('payouts_held');

    const reverted = await handleFraudActionChanged(
      { tenantDb },
      {
        action_id: 'act-1',
        action_type: 'hold_payouts',
        status: 'reverted',
        target_id: payeeId,
      },
    );
    expect(reverted.applied).toBe(true);

    const rowRestored = await tenantDb
      .selectFrom('payments_payee')
      .select(['state'])
      .where('id', '=', payeeId)
      .executeTakeFirstOrThrow();
    expect(rowRestored.state).toBe('active');

    // Re-hold then expire -> also restores cleanly.
    await handleFraudActionChanged(
      { tenantDb },
      {
        action_id: 'act-2',
        action_type: 'hold_payouts',
        status: 'active',
        target_id: payeeId,
      },
    );
    const expired = await handleFraudActionChanged(
      { tenantDb },
      {
        action_id: 'act-2',
        action_type: 'hold_payouts',
        status: 'expired',
        target_id: payeeId,
      },
    );
    expect(expired.applied).toBe(true);
    const rowAfterExpire = await tenantDb
      .selectFrom('payments_payee')
      .select(['state'])
      .where('id', '=', payeeId)
      .executeTakeFirstOrThrow();
    expect(rowAfterExpire.state).toBe('active');
  });

  it('block_payment_method marca blocked_at no cartão salvo e reverted/expired limpa blocked_at', async () => {
    const blocked = await handleFraudActionChanged(
      { platformDb },
      {
        action_id: 'act-card-1',
        action_type: 'block_payment_method',
        status: 'active',
        target_id: CARD_ID,
        occurred_at: '2026-12-16T18:00:00.000Z',
      },
    );
    expect(blocked.applied).toBe(true);

    const rowBlocked = await platformDb
      .selectFrom('payments_saved_card')
      .select(['blocked_at'])
      .where('id', '=', CARD_ID)
      .executeTakeFirstOrThrow();
    expect(rowBlocked.blocked_at).not.toBeNull();

    const unblocked = await handleFraudActionChanged(
      { platformDb },
      {
        action_id: 'act-card-1',
        action_type: 'block_payment_method',
        status: 'reverted',
        target_id: CARD_ID,
      },
    );
    expect(unblocked.applied).toBe(true);

    const rowUnblocked = await platformDb
      .selectFrom('payments_saved_card')
      .select(['blocked_at'])
      .where('id', '=', CARD_ID)
      .executeTakeFirstOrThrow();
    expect(rowUnblocked.blocked_at).toBeNull();
  });
});
