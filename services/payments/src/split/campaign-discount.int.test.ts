import { db as openMigrationDb } from '@koovela/migrations';
import { money } from '@koovela/platform-money';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as upTenant } from '../../migrations/0001_tenant.ts';
import { up as upOutbox } from '../../migrations/0004_outbox_columns.ts';
import { up as upRelaxSplit } from '../../migrations/0005_relax_split_part_checks.ts';
import { up as upCheckoutSplit } from '../../migrations/0006_checkout_tenant.ts';
import { up as upRelaxChecks } from '../../migrations/0008_relax_checkout_checks.ts';
import {
  buildAndPersistSplit,
  MutuallyExclusiveDiscountError,
  resolveDiscountBase,
} from './build.ts';

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;

beforeAll(async () => {
  mysql = await startMysql();
  const root = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  });
  await sql`CREATE DATABASE IF NOT EXISTS test_payments_campaign`.execute(root);
  await root.destroy();
  db = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: 'test_payments_campaign',
  } as never) as never;
  await sql`USE test_payments_campaign`.execute(db);
  await upTenant(db);
  await upOutbox(db);
  await upRelaxSplit(db);
  await upCheckoutSplit(db);
  await upRelaxChecks(db);
}, 120_000);

afterAll(async () => {
  await db?.destroy();
  await mysql?.stop();
});

describe('Split com desconto de campanha vs fidelidade ([D17], T068)', () => {
  it('desconto de campanha segue [D17] com comissão na base descontada e Σ partes === líquido', async () => {
    const fullPrice = money(10_000n);
    const campaignDiscount = money(2_000n); // R$ 20,00 off
    const { chargedCents, commissionBaseCents } = resolveDiscountBase({
      fullPriceCents: fullPrice,
      campaignDiscountCents: campaignDiscount,
      commissionBase: 'discounted',
    });

    expect(chargedCents).toBe(8_000n);
    expect(commissionBaseCents).toBe(8_000n);

    // 40% commission on discounted base = 3_200c
    const commissionCents = (commissionBaseCents * 4_000n) / 10_000n;
    const pspFee = money(240n);

    const result = await db.transaction().execute((trx) =>
      buildAndPersistSplit(trx, {
        paymentId: 'pmt_camp01_0000001_0000001',
        grossCents: money(chargedCents),
        pspFeeCents: pspFee,
        feeConfigVersionId: 'fcv_000001_0000001_0000001',
        takeRateBps: 500, // 5% of 8000 = 400
        bookingFeeCents: money(100n),
        commissionCents: money(commissionCents),
        commissionRuleVersionId: 'crv_camp01_0000001_0000001',
        businessPayeeId: 'pay_biz001_0000001_0000001',
        professionalId: 'pro_camp01_0000001_0000001',
        professionalPayeeId: 'pay_pro001_0000001_0000001',
        professionalHasActivePayee: true,
        campaignDiscountCents: campaignDiscount,
      }),
    );

    expect(result.netCents).toBe(7_760n);
    expect(result.parts.find((p) => p.party === 'professional')?.amountCents).toBe(3_200n);
    expect(result.parts.find((p) => p.party === 'koovela_take')?.amountCents).toBe(400n);
    expect(result.parts.find((p) => p.party === 'koovela_booking_fee')?.amountCents).toBe(100n);
    expect(result.parts.find((p) => p.party === 'business')?.amountCents).toBe(4_060n);

    const sum = result.parts.reduce((acc, p) => acc + p.amountCents, 0n);
    expect(sum).toBe(result.netCents);

    const postings = await db
      .selectFrom('payments_posting')
      .select(['amount_cents'])
      .where('journal_id', '=', result.journalId!)
      .execute();
    expect(postings.reduce((acc, p) => acc + BigInt(p.amount_cents), 0n)).toBe(0n);
  });

  it('desconto de fidelidade 100% (serviço grátis) resulta em pagamento zero sem split', async () => {
    const { chargedCents } = resolveDiscountBase({
      fullPriceCents: money(6_000n),
      loyaltyDiscountCents: money(6_000n),
      commissionBase: 'discounted',
    });
    expect(chargedCents).toBe(0n);

    const result = await db.transaction().execute((trx) =>
      buildAndPersistSplit(trx, {
        paymentId: 'pmt_loyl01_0000001_0000001',
        grossCents: money(chargedCents),
        pspFeeCents: money(0n),
        feeConfigVersionId: 'fcv_000001_0000001_0000001',
        takeRateBps: 500,
        bookingFeeCents: money(100n),
        businessPayeeId: 'pay_biz001_0000001_0000001',
        loyaltyDiscountCents: money(6_000n),
      }),
    );

    expect(result.zeroAmount).toBe(true);
    expect(result.splitId).toBeNull();
    expect(result.parts).toEqual([]);
  });

  it('desconto de campanha e fidelidade são mutuamente exclusivos no mesmo agendamento', async () => {
    expect(() =>
      resolveDiscountBase({
        fullPriceCents: money(10_000n),
        loyaltyDiscountCents: money(1_000n),
        campaignDiscountCents: money(500n),
        commissionBase: 'discounted',
      }),
    ).toThrow(MutuallyExclusiveDiscountError);

    const paymentId = 'pmt_excl01_0000001_0000001';
    await expect(
      db.transaction().execute((trx) =>
        buildAndPersistSplit(trx, {
          paymentId,
          grossCents: money(8_500n),
          pspFeeCents: money(200n),
          feeConfigVersionId: 'fcv_000001_0000001_0000001',
          takeRateBps: 500,
          bookingFeeCents: money(0n),
          businessPayeeId: 'pay_biz001_0000001_0000001',
          loyaltyDiscountCents: money(1_000n),
          campaignDiscountCents: money(500n),
        }),
      ),
    ).rejects.toThrow(MutuallyExclusiveDiscountError);

    const splits = await db
      .selectFrom('payments_split')
      .select('id')
      .where('payment_id', '=', paymentId)
      .execute();
    expect(splits).toHaveLength(0);
  });
});
