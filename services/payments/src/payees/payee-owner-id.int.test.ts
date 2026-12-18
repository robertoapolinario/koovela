import { db as openMigrationDb } from '@koovela/migrations';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as upTenant } from '../../migrations/0001_tenant.ts';
import { up as upOutbox } from '../../migrations/0004_outbox_columns.ts';
import {
  down as downPayeeOwnerId,
  up as upPayeeOwnerId,
} from '../../migrations/0017_payee_owner_id.ts';
import { applyPayeeWebhookState, isOnlinePaymentAllowed, registerPayee } from './payees.ts';

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;

beforeAll(async () => {
  mysql = await startMysql();
  const conn = {
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  };
  const root = openMigrationDb(conn);
  await sql`CREATE DATABASE IF NOT EXISTS test_payee_owner`.execute(root);
  await root.destroy();
  db = openMigrationDb({ ...conn, database: 'test_payee_owner' } as never) as never;
  await sql`USE test_payee_owner`.execute(db);
  await upTenant(db);
  await upOutbox(db);
}, 120_000);

afterAll(async () => {
  await db?.destroy();
  await mysql?.stop();
});

const actor = {
  id: randomUUID(),
  profile: 'owner' as const,
  ip: '127.0.0.1',
  requestId: randomUUID(),
  correlationId: randomUUID(),
};

function register(ownerRef: string) {
  return registerPayee(db, new FakePaymentProvider(), {
    tenantId: randomUUID(),
    level: 'business',
    ownerRef,
    holderKind: 'pj',
    holderName: 'Salão UUID LTDA',
    holderDocument: '12345678000199',
    bankAccount: { bank_code: '001', branch: '0001', account: '12345', type: 'checking' },
    actor,
  });
}

describe('dono do recebedor em 36 caracteres (0017, expand)', () => {
  it('a migração sobe, desce e sobe de novo sem perder o formato antigo', async () => {
    await upPayeeOwnerId(db);
    await downPayeeOwnerId(db);
    await upPayeeOwnerId(db);
    const cols = await sql<{
      COLUMN_NAME: string;
      IS_NULLABLE: string;
      CHARACTER_MAXIMUM_LENGTH: number;
    }>`
      SELECT COLUMN_NAME, IS_NULLABLE, CHARACTER_MAXIMUM_LENGTH FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = 'test_payee_owner' AND TABLE_NAME = 'payments_payee' AND COLUMN_NAME IN ('owner_id', 'owner_ref')
    `.execute(db);
    const byName = new Map(cols.rows.map((c) => [c.COLUMN_NAME, c]));
    expect(Number(byName.get('owner_id')?.CHARACTER_MAXIMUM_LENGTH)).toBe(36);
    expect(byName.get('owner_ref')?.IS_NULLABLE).toBe('YES');
  });

  it('negócio com id UUID cadastra recebedor, e o pagamento online libera quando o PSP ativa', async () => {
    const businessId = randomUUID();
    const res = await register(businessId);

    const row = await db
      .selectFrom('payments_payee')
      .select(['owner_id', 'owner_ref', 'psp_recipient_ref'])
      .where('id', '=', res.payee_id)
      .executeTakeFirstOrThrow();
    expect(row.owner_id).toBe(businessId);
    expect(row.owner_ref).toBeNull();

    expect(await isOnlinePaymentAllowed(db, businessId)).toBe(false);
    await applyPayeeWebhookState(db, {
      tenantId: randomUUID(),
      pspRecipientRef: row.psp_recipient_ref,
      state: 'active',
      correlationId: randomUUID(),
    });
    expect(await isOnlinePaymentAllowed(db, businessId)).toBe(true);

    const events = await db
      .selectFrom('payments_outbox')
      .select('payload')
      .where('event_type', '=', 'payments.payee.changed')
      .execute();
    expect(events.map((e) => JSON.stringify(e.payload)).join('\n')).toContain(businessId);
  });

  it('id curto (registro antigo) continua gravado nas duas colunas e encontrado', async () => {
    const res = await register('biz-curto-1');
    const row = await db
      .selectFrom('payments_payee')
      .select(['owner_id', 'owner_ref'])
      .where('id', '=', res.payee_id)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ owner_id: 'biz-curto-1', owner_ref: 'biz-curto-1' });

    // Registro gravado antes da 0017: só a coluna antiga preenchida.
    await db
      .updateTable('payments_payee')
      .set({ owner_id: null })
      .where('id', '=', res.payee_id)
      .execute();
    await db
      .updateTable('payments_payee')
      .set({ state: 'active' })
      .where('id', '=', res.payee_id)
      .execute();
    expect(await isOnlinePaymentAllowed(db, 'biz-curto-1')).toBe(true);
  });
});
