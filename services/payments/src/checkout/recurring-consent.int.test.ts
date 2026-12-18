import { db as openMigrationDb } from '@koovela/migrations';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as up0002 } from '../../migrations/0002_saved_card.ts';
import { up as up0007 } from '../../migrations/0007_saved_cards_and_attempts.ts';
import { up as up0013 } from '../../migrations/0013_saved_card_consumer_ref.ts';
import { findRecurringConsent } from './cards.ts';

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;
const NOW = new Date('2026-12-17T12:00:00.000Z');

beforeAll(async () => {
  mysql = await startMysql();
  const conn = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = openMigrationDb(conn);
  await sql`CREATE DATABASE IF NOT EXISTS test_recurring_consent`.execute(root);
  await root.destroy();
  db = openMigrationDb(conn, 'test_recurring_consent', 4) as never;
  await up0002(db as never);
  await up0007(db as never);
  await up0013(db as never);
}, 120_000);

afterAll(async () => {
  await db?.destroy();
  await mysql?.stop();
});

let n = 0;
async function card(consumerId: string, over: Record<string, unknown>): Promise<string> {
  n += 1;
  const id = `crd_rc${String(n).padStart(4, '0')}_0000001_0000001`;
  await db
    .insertInto('payments_saved_card')
    .values({ id, consumer_id: consumerId, psp_card_token: `tok_${n}`, brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2030, consent_purchase_at: NOW, ...over })
    .execute();
  return id;
}

describe('consentimento recorrente para a 013 (getRecurringConsent; REQ-SER-003)', () => {
  it('devolve o cartão vigente mais recente e ignora revogado, removido, bloqueado, vencido e sem consentimento', async () => {
    // payments_saved_card.consumer_id ainda é CHAR(26) (0002); o id do teste respeita a coluna.
    const c = 'con_rc0001_0000001_0000001';
    await card(c, {});
    await card(c, { consent_recurring_at: new Date('2026-12-10T00:00:00Z'), consent_recurring_revoked_at: new Date('2026-12-11T00:00:00Z') });
    await card(c, { consent_recurring_at: new Date('2026-12-12T00:00:00Z'), removed_at: new Date('2026-12-13T00:00:00Z') });
    await card(c, { consent_recurring_at: new Date('2026-12-14T00:00:00Z'), blocked_at: new Date('2026-12-15T00:00:00Z') });
    await card(c, { consent_recurring_at: new Date('2026-12-16T00:00:00Z'), exp_month: 1, exp_year: 2026 });
    expect(await findRecurringConsent(db, c, NOW)).toBeNull();

    const older = await card(c, { consent_recurring_at: new Date('2026-12-01T00:00:00Z') });
    const newer = await card(c, { consent_recurring_at: new Date('2026-12-05T00:00:00Z') });
    expect(await findRecurringConsent(db, c, NOW)).toEqual({ saved_card_id: newer, consent_recurring_at: '2026-12-05T00:00:00.000Z' });
    expect(older).not.toBe(newer);

    expect(await findRecurringConsent(db, 'con_rc0002_0000001_0000001', NOW)).toBeNull();
  });
});
