import { db as openMigrationDb } from '@koovela/migrations';
import { money } from '@koovela/platform-money';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as upTenant } from '../../migrations/0001_tenant.ts';
import { up as upOutbox } from '../../migrations/0004_outbox_columns.ts';
import { up as upRelaxSplit } from '../../migrations/0005_relax_split_part_checks.ts';
import { up as upCheckoutSplit } from '../../migrations/0006_checkout_tenant.ts';
import { up as upRelaxChecks } from '../../migrations/0008_relax_checkout_checks.ts';
import { up as upPayeeOwnerId } from '../../migrations/0017_payee_owner_id.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';
import { buildComboStepSplit } from './combo-steps.ts';
import { releasePendingProfessionalSplits } from './release-pending.ts';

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
  await sql`CREATE DATABASE IF NOT EXISTS test_payments_combo`.execute(root);
  await root.destroy();
  db = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: 'test_payments_combo',
  } as never) as never;
  await sql`USE test_payments_combo`.execute(db);
  await upTenant(db);
  await upOutbox(db);
  await upRelaxSplit(db);
  await upCheckoutSplit(db);
  await upRelaxChecks(db);
  await upPayeeOwnerId(db);
}, 120_000);

afterAll(async () => {
  await db?.destroy();
  await mysql?.stop();
});

const actor = {
  id: '01900000-0000-7000-8000-000000000010',
  profile: 'professional' as const,
  ip: '127.0.0.1',
  requestId: '01900000-0000-7000-8000-000000000020',
  correlationId: '01900000-0000-7000-8000-000000000030',
};

describe('Split de combo com troca entre 2 profissionais (T069, MySQL Testcontainers)', () => {
  it('gera uma parte professional por etapa usando discount_share_cents e regra de comissão da etapa com Σ partes === líquido', async () => {
    const provider = new FakePaymentProvider();
    const businessPayeeId = 'pay_biz001_0000001_0000001';
    const pro1Id = 'pro_cmb001_0000001_0000001';
    const pro1PayeeId = 'pay_pro001_0000001_0000001';
    const pro2Id = 'pro_cmb002_0000001_0000001';

    // Combo: Step 0 (Haircut R$ 100, discount share R$ 10 -> base R$ 90, 40% comm = R$ 36)
    //        Step 1 (Beard   R$  50, discount share R$  5 -> base R$ 45, 30% comm = R$ 13.50)
    // Total gross = R$ 135 (13_500c), PSP fee = 405c -> net = 13_095c
    const result = await db.transaction().execute((trx) =>
      buildComboStepSplit(trx, {
        paymentId: 'pmt_cmbo01_0000001_0000001',
        grossCents: money(13_500n),
        pspFeeCents: money(405n),
        feeConfigVersionId: 'fcv_000001_0000001_0000001',
        takeRateBps: 500, // floor(13500 * 500 / 10000) = 675c
        bookingFeeCents: money(200n),
        businessPayeeId,
        steps: [
          {
            stepIndex: 0,
            servicePriceCents: money(10_000n),
            discountShareCents: money(1_000n),
            professionalId: pro1Id,
            professionalPayeeId: pro1PayeeId,
            professionalHasActivePayee: true,
            commissionCents: money(3_600n),
            commissionRuleVersionId: 'crv_step00_0000001_0000001',
          },
          {
            stepIndex: 1,
            servicePriceCents: money(5_000n),
            discountShareCents: money(500n),
            professionalId: pro2Id,
            professionalPayeeId: null,
            professionalHasActivePayee: false,
            commissionCents: money(1_350n),
            commissionRuleVersionId: 'crv_step01_0000001_0000001',
          },
        ],
      }),
    );

    expect(result.zeroAmount).toBe(false);
    expect(result.netCents).toBe(13_095n);

    const proParts = result.parts.filter((p) => p.party === 'professional');
    expect(proParts).toHaveLength(2);
    expect(proParts[0]).toMatchObject({
      party: 'professional',
      payeeId: pro1PayeeId,
      amountCents: 3_600n,
      status: 'settled',
      stepIndex: 0,
      commissionRuleVersionId: 'crv_step00_0000001_0000001',
    });
    expect(proParts[1]).toMatchObject({
      party: 'professional',
      payeeId: pro2Id,
      amountCents: 1_350n,
      status: 'pending_professional',
      stepIndex: 1,
      commissionRuleVersionId: 'crv_step01_0000001_0000001',
    });

    const businessPart = result.parts.find((p) => p.party === 'business');
    expect(businessPart?.amountCents).toBe(13_095n - 675n - 200n - 3_600n - 1_350n);

    // Verify DB sum === net_cents
    const dbParts = await db
      .selectFrom('payments_split_part')
      .select(['party', 'amount_cents', 'status'])
      .where('split_id', '=', result.splitId!)
      .execute();
    const dbSum = dbParts.reduce((acc, r) => acc + BigInt(r.amount_cents), 0n);
    expect(dbSum).toBe(13_095n);

    // Verify balanced ledger
    const postings = await db
      .selectFrom('payments_posting')
      .select(['amount_cents'])
      .where('journal_id', '=', result.journalId!)
      .execute();
    expect(postings.reduce((acc, p) => acc + BigInt(p.amount_cents), 0n)).toBe(0n);

    // Activate Pro 2 payee and release only Pro 2's pending step part
    const pro2Payee = await registerPayee(db, provider, {
      tenantId: '01900000-0000-7000-8000-000000000001',
      level: 'professional',
      ownerRef: pro2Id,
      holderKind: 'pf',
      holderName: 'Colaborador 2',
      holderDocument: '98765432100',
      bankAccount: { bank_code: '341', branch: '0002', account: '11223', type: 'checking' },
      actor,
    });
    await applyPayeeWebhookState(db, {
      tenantId: '01900000-0000-7000-8000-000000000001',
      pspRecipientRef: pro2Payee.psp_recipient_ref,
      state: 'active',
      correlationId: 'corr-combo-act2',
    });

    const released = await db.transaction().execute((trx) =>
      releasePendingProfessionalSplits(trx, {
        professionalId: pro2Id,
        professionalPayeeId: pro2Payee.payee_id,
        correlationId: 'corr-combo-rel2',
      }),
    );

    expect(released.releasedCount).toBe(1);
    expect(released.totalReleasedCents).toBe(1_350n);
  });
});
