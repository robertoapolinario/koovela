import { SplitExceedsNetError } from '@koovela/domain-split';
import { db as openMigrationDb } from '@koovela/migrations';
import { money, type Money } from '@koovela/platform-money';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as upTenant } from '../../migrations/0001_tenant.ts';
import { up as upOutbox } from '../../migrations/0004_outbox_columns.ts';
import { up as upRelaxSplitChecks } from '../../migrations/0005_relax_split_part_checks.ts';
import { up as upPayeeOwnerId } from '../../migrations/0017_payee_owner_id.ts';
import { JournalImbalanceError } from '../ledger/journal.ts';
import { persistJournalEntry } from '../ledger/persist.ts';
import { applyPayeeWebhookState, registerPayee } from '../payees/payees.ts';
import { buildAndPersistSplit } from './build.ts';
import {
  InactiveProfessionalPayeeError,
  releasePendingProfessionalSplits,
} from './release-pending.ts';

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
  await sql`CREATE DATABASE IF NOT EXISTS test_payments_split`.execute(root);
  await root.destroy();
  db = openMigrationDb({
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
    database: 'test_payments_split',
  } as never) as never;
  await sql`USE test_payments_split`.execute(db);
  await upTenant(db);
  await upOutbox(db);
  await upRelaxSplitChecks(db);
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

describe('US3 — Split exato e livro financeiro (T021, MySQL Testcontainers)', () => {
  it('colaborador sem recebedor gera pending_professional e libera ao ativar recebedor (REQ-PAG-043)', async () => {
    const provider = new FakePaymentProvider();
    const businessPayeeId = 'pay_biz001_0000001_0000001';
    const proIdA = 'pro_00000a_0000001_0000001';
    const proIdB = 'pro_00000b_0000001_0000001';

    // Split for Pro A (no active payee)
    const splitA = await db.transaction().execute((trx) =>
      buildAndPersistSplit(trx, {
        paymentId: 'pmt_pend0a_0000001_0000001',
        grossCents: money(10_000n),
        pspFeeCents: money(350n),
        feeConfigVersionId: 'fcv_000001_0000001_0000001',
        takeRateBps: 500, // 5% = 500c
        bookingFeeCents: money(200n),
        professionalId: proIdA,
        professionalHasActivePayee: false,
        commissionCents: money(4_000n),
        commissionRuleVersionId: 'crv_000001_0000001_0000001',
        businessPayeeId,
      }),
    );

    // Split for Pro B (also no active payee, to verify isolation on release)
    const splitB = await db.transaction().execute((trx) =>
      buildAndPersistSplit(trx, {
        paymentId: 'pmt_pend0b_0000001_0000001',
        grossCents: money(8_000n),
        pspFeeCents: money(200n),
        feeConfigVersionId: 'fcv_000001_0000001_0000001',
        takeRateBps: 500,
        bookingFeeCents: money(0n),
        professionalId: proIdB,
        professionalHasActivePayee: false,
        commissionCents: money(2_500n),
        businessPayeeId,
      }),
    );

    expect(splitA.zeroAmount).toBe(false);
    expect(splitA.netCents).toBe(9_650n);
    const proPartA = splitA.parts.find((p) => p.party === 'professional');
    expect(proPartA?.status).toBe('pending_professional');
    expect(proPartA?.amountCents).toBe(4_000n);

    // Register payee for Pro A (starts as under_review)
    const proPayee = await registerPayee(db, provider, {
      tenantId: '01900000-0000-7000-8000-000000000001',
      level: 'professional',
      ownerRef: proIdA,
      holderKind: 'pf',
      holderName: 'Colaborador A',
      holderDocument: '12345678901',
      bankAccount: { bank_code: '001', branch: '0001', account: '54321', type: 'checking' },
      actor: { ...actor, profile: 'professional' },
    });

    // Must reject release while payee is still under_review
    await expect(
      db.transaction().execute((trx) =>
        releasePendingProfessionalSplits(trx, {
          professionalId: proIdA,
          professionalPayeeId: proPayee.payee_id,
          correlationId: 'corr-rel-fail',
        }),
      ),
    ).rejects.toThrow(InactiveProfessionalPayeeError);

    // Activate Pro A's payee via webhook
    await applyPayeeWebhookState(db, {
      tenantId: '01900000-0000-7000-8000-000000000001',
      pspRecipientRef: proPayee.psp_recipient_ref,
      state: 'active',
      correlationId: 'corr-act-a',
    });

    // Release pending splits for Pro A
    const released = await db.transaction().execute((trx) =>
      releasePendingProfessionalSplits(trx, {
        professionalId: proIdA,
        professionalPayeeId: proPayee.payee_id,
        correlationId: 'corr-rel-ok',
      }),
    );

    expect(released.releasedCount).toBe(1);
    expect(released.totalReleasedCents).toBe(4_000n);
    expect(released.journalIds.length).toBe(1);

    // Verify DB state: Pro A is settled with active payee, Pro B remains pending_professional
    const rowA = await db
      .selectFrom('payments_split_part')
      .select(['status', 'payee_id'])
      .where('id', '=', proPartA!.id)
      .executeTakeFirstOrThrow();
    expect(rowA.status).toBe('settled');
    expect(rowA.payee_id).toBe(proPayee.payee_id);

    const proPartB = splitB.parts.find((p) => p.party === 'professional');
    const rowB = await db
      .selectFrom('payments_split_part')
      .select(['status'])
      .where('id', '=', proPartB!.id)
      .executeTakeFirstOrThrow();
    expect(rowB.status).toBe('pending_professional');

    // Verify transfer journal entry is balanced (sum === 0)
    const transferPostings = await db
      .selectFrom('payments_posting')
      .select(['account_code', 'amount_cents'])
      .where('journal_id', '=', released.journalIds[0]!)
      .execute();
    const transferSum = transferPostings.reduce((acc, p) => acc + BigInt(p.amount_cents), 0n);
    expect(transferSum).toBe(0n);
    expect(transferPostings.map((p) => p.account_code).sort()).toEqual([
      'professional_payable',
      'professional_pending',
    ]);
  });

  it('Koovela + comissão > líquido falha fechado, emite alerta e não persiste linhas', async () => {
    const alerts: Array<{ paymentId: string; netCents: bigint; requiredCents: bigint }> = [];
    const paymentId = 'pmt_ovfl01_0000001_0000001';

    await expect(
      db.transaction().execute((trx) =>
        buildAndPersistSplit(trx, {
          paymentId,
          grossCents: money(5_000n),
          pspFeeCents: money(500n), // net = 4500
          feeConfigVersionId: 'fcv_000001_0000001_0000001',
          takeRateBps: 1_000, // 500
          bookingFeeCents: money(500n), // 500
          commissionCents: money(4_000n), // total non-biz = 5000 > 4500
          businessPayeeId: 'pay_biz001_0000001_0000001',
          onSplitOverflowAlert: (info) => alerts.push(info),
        }),
      ),
    ).rejects.toThrow(SplitExceedsNetError);

    expect(alerts).toEqual([{ paymentId, netCents: 4_500n, requiredCents: 5_000n }]);

    const splits = await db
      .selectFrom('payments_split')
      .select('id')
      .where('payment_id', '=', paymentId)
      .execute();
    expect(splits).toHaveLength(0);

    const journals = await db
      .selectFrom('payments_journal')
      .select('id')
      .where('reference_id', '=', paymentId)
      .execute();
    expect(journals).toHaveLength(0);
  });

  it('vertical de saúde (REQ-PAG-046): apenas taxa de agendamento Koovela + estabelecimento', async () => {
    const paymentId = 'pmt_hlth01_0000001_0000001';
    const result = await db.transaction().execute((trx) =>
      buildAndPersistSplit(trx, {
        paymentId,
        grossCents: money(2_000n),
        pspFeeCents: money(100n), // net = 1900
        feeConfigVersionId: 'fcv_hlth01_0000001_0000001',
        takeRateBps: 1_000, // must be ignored in health vertical
        bookingFeeCents: money(500n),
        idleFeeBps: 500, // must be ignored in health vertical
        commissionCents: money(800n), // must be ignored in health vertical
        isHealthVertical: true,
        businessPayeeId: 'pay_biz001_0000001_0000001',
        professionalId: 'pro_hlth01_0000001_0000001',
        professionalPayeeId: 'pay_pro001_0000001_0000001',
        professionalHasActivePayee: true,
      }),
    );

    expect(result.netCents).toBe(1_900n);
    expect(result.parts.map((p) => ({ party: p.party, amountCents: p.amountCents }))).toEqual([
      { party: 'koovela_booking_fee', amountCents: 500n },
      { party: 'business', amountCents: 1_400n },
    ]);

    const dbParts = await db
      .selectFrom('payments_split_part')
      .select(['party', 'amount_cents'])
      .where('split_id', '=', result.splitId!)
      .execute();
    expect(dbParts.reduce((acc, r) => acc + BigInt(r.amount_cents), 0n)).toBe(1_900n);
  });

  it('taxa por agendamento retida no split + taxa efetiva do PSP vinda do webhook (REQ-PAG-042)', async () => {
    const paymentId = 'pmt_bfee01_0000001_0000001';
    const actualWebhookPspFee = money(417n); // effective PSP fee from webhook (odd cents)

    const result = await db.transaction().execute((trx) =>
      buildAndPersistSplit(trx, {
        paymentId,
        grossCents: money(12_345n),
        pspFeeCents: actualWebhookPspFee,
        feeConfigVersionId: 'fcv_000002_0000001_0000001',
        takeRateBps: 333, // floor(12345 * 333 / 10000) = 411
        bookingFeeCents: money(250n),
        idleFeeBps: 150, // floor(12345 * 150 / 10000) = 185
        commissionCents: money(3_000n),
        businessPayeeId: 'pay_biz001_0000001_0000001',
        professionalId: 'pro_actv01_0000001_0000001',
        professionalPayeeId: 'pay_pro001_0000001_0000001',
        professionalHasActivePayee: true,
      }),
    );

    const expectedNet = 12_345n - 417n; // 11928
    expect(result.netCents).toBe(expectedNet);
    expect(result.parts.find((p) => p.party === 'koovela_take')?.amountCents).toBe(411n);
    expect(result.parts.find((p) => p.party === 'koovela_booking_fee')?.amountCents).toBe(250n);
    expect(result.parts.find((p) => p.party === 'koovela_idle_fee')?.amountCents).toBe(185n);
    expect(result.parts.find((p) => p.party === 'professional')?.amountCents).toBe(3_000n);
    expect(result.parts.find((p) => p.party === 'professional')?.status).toBe('settled');
    expect(result.parts.find((p) => p.party === 'business')?.amountCents).toBe(
      expectedNet - 411n - 250n - 185n - 3_000n,
    );

    const postings = await db
      .selectFrom('payments_posting')
      .select(['amount_cents'])
      .where('journal_id', '=', result.journalId!)
      .execute();
    expect(postings.reduce((acc, p) => acc + BigInt(p.amount_cents), 0n)).toBe(0n);
  });

  it('serviço gratuito (valor zero) não gera split nem lançamento financeiro', async () => {
    const paymentId = 'pmt_zero01_0000001_0000001';
    const result = await db.transaction().execute((trx) =>
      buildAndPersistSplit(trx, {
        paymentId,
        grossCents: money(0n),
        pspFeeCents: money(0n),
        feeConfigVersionId: 'fcv_000001_0000001_0000001',
        takeRateBps: 500,
        bookingFeeCents: money(200n),
        commissionCents: money(0n),
        businessPayeeId: 'pay_biz001_0000001_0000001',
      }),
    );

    expect(result.zeroAmount).toBe(true);
    expect(result.splitId).toBeNull();
    expect(result.journalId).toBeNull();
    expect(result.parts).toEqual([]);

    const splits = await db
      .selectFrom('payments_split')
      .select('id')
      .where('payment_id', '=', paymentId)
      .execute();
    expect(splits).toHaveLength(0);
  });

  it('persistJournalEntry rejeita lançamento desbalanceado', async () => {
    await expect(
      db.transaction().execute((trx) =>
        persistJournalEntry(trx, {
          kind: 'payment_approved',
          referenceId: 'pmt_unbal1_0000001_0000001',
          postings: [
            { accountCode: 'psp_receivable', amountCents: 1_000n as unknown as Money },
            { accountCode: 'merchant_payable', amountCents: -900n as unknown as Money },
          ],
        }),
      ),
    ).rejects.toThrow(JournalImbalanceError);
  });
});
