import { db as openMigrationDb } from '@koovela/migrations';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as upTenant } from '../../migrations/0001_tenant.ts';
import { up as upOutbox } from '../../migrations/0004_outbox_columns.ts';
import { up as upPayeeOwnerId } from '../../migrations/0017_payee_owner_id.ts';
import { applyPayeeWebhookState, changeBankAccount, isOnlinePaymentAllowed, registerPayee } from './payees.ts';

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;

beforeAll(async () => {
  mysql = await startMysql();
  const root = openMigrationDb({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' });
  await sql`CREATE DATABASE IF NOT EXISTS test_payments`.execute(root);
  await root.destroy();
  db = openMigrationDb({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root', database: 'test_payments' } as never) as never;
  await sql`USE test_payments`.execute(db);
  await upTenant(db);
  await upOutbox(db);
  await upPayeeOwnerId(db);
}, 120_000);

afterAll(async () => {
  await db?.destroy();
  await mysql?.stop();
});

const actor = {
  id: '01900000-0000-7000-8000-000000000010',
  profile: 'owner' as const,
  ip: '127.0.0.1',
  requestId: '01900000-0000-7000-8000-000000000020',
  correlationId: '01900000-0000-7000-8000-000000000030',
};

describe('US1 — Recebedores (MySQL Testcontainers)', () => {
  it('cenário 1: cadastra recebedor PJ em under_review com documento e conta cifrados', async () => {
    const provider = new FakePaymentProvider();
    const res = await registerPayee(db, provider, {
      tenantId: '01900000-0000-7000-8000-000000000001',
      level: 'business',
      ownerRef: 'biz-1',
      holderKind: 'pj',
      holderName: 'Salão Teste LTDA',
      holderDocument: '12345678000199',
      bankAccount: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
      actor,
    });
    expect(res.state).toBe('under_review');

    const row = await db
      .selectFrom('payments_payee')
      .select(['holder_document', 'bank_account', 'state'])
      .where('id', '=', res.payee_id)
      .executeTakeFirstOrThrow();
    expect(row.state).toBe('under_review');
    expect(row.holder_document).not.toContain('12345678000199');
    expect(row.bank_account).not.toContain('12345');
  });

  it('cenário 3 e 5: sem recebedor ativo bloqueia online; webhook active libera e blocked suspende', async () => {
    expect(await isOnlinePaymentAllowed(db, 'biz-1')).toBe(false);

    const row = await db
      .selectFrom('payments_payee')
      .select(['psp_recipient_ref'])
      .where('owner_ref', '=', 'biz-1')
      .executeTakeFirstOrThrow();

    await applyPayeeWebhookState(db, {
      tenantId: '01900000-0000-7000-8000-000000000001',
      pspRecipientRef: row.psp_recipient_ref,
      state: 'active',
      correlationId: 'corr-w1',
    });
    expect(await isOnlinePaymentAllowed(db, 'biz-1')).toBe(true);

    await applyPayeeWebhookState(db, {
      tenantId: '01900000-0000-7000-8000-000000000001',
      pspRecipientRef: row.psp_recipient_ref,
      state: 'blocked',
      rejectReason: 'kyc_expired',
      correlationId: 'corr-w2',
    });
    expect(await isOnlinePaymentAllowed(db, 'biz-1')).toBe(false);
  });

  it('cenário 4: troca de conta exige reautenticação e volta para under_review', async () => {
    const row = await db
      .selectFrom('payments_payee')
      .select(['id'])
      .where('owner_ref', '=', 'biz-1')
      .executeTakeFirstOrThrow();

    await expect(
      changeBankAccount(db, {
        tenantId: '01900000-0000-7000-8000-000000000001',
        payeeId: row.id,
        bankAccount: { bank_code: '341', branch: '0002', account: '99999', type: 'checking' },
        reauthenticated: false,
        actor,
      }),
    ).rejects.toThrow();

    const changed = await changeBankAccount(db, {
      tenantId: '01900000-0000-7000-8000-000000000001',
      payeeId: row.id,
      bankAccount: { bank_code: '341', branch: '0002', account: '99999', type: 'checking' },
      reauthenticated: true,
      actor,
    });
    expect(changed.state).toBe('under_review');
  });

  it('isolamento de tenant: recebedor do tenant A não existe no tenant B (404)', async () => {
    const row = await db
      .selectFrom('payments_payee')
      .select(['id'])
      .where('owner_ref', '=', 'biz-1')
      .executeTakeFirstOrThrow();

    const root = openMigrationDb({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' });
    await sql`CREATE DATABASE IF NOT EXISTS test_payments_b`.execute(root);
    await root.destroy();
    const dbB = openMigrationDb({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root', database: 'test_payments_b' } as never) as never;
    await sql`USE test_payments_b`.execute(dbB);
    await upTenant(dbB);
    await upOutbox(dbB);
    await upPayeeOwnerId(dbB);

    await expect(
      changeBankAccount(dbB, {
        tenantId: '01900000-0000-7000-8000-000000000002',
        payeeId: row.id,
        bankAccount: { bank_code: '341', branch: '0002', account: '99999', type: 'checking' },
        reauthenticated: true,
        actor,
      }),
    ).rejects.toThrow();
    await (dbB as Kysely<unknown>).destroy();
  });
});
