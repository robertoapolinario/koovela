import ExcelJS from 'exceljs';
import type { Kysely } from 'kysely';
import { appointmentOf } from '../checkout/payment-appointment.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = Kysely<any>;

const DAY_MS = 86_400_000;
const RECEIVED_STATES = ['approved', 'partially_refunded', 'refunded', 'charged_back'];
const KOOVELA_PARTIES = new Set([
  'koovela',
  'koovela_take',
  'koovela_booking_fee',
  'koovela_idle_fee',
]);
const ON_SITE_METHODS = new Set([
  'cash',
  'pos',
  'on_site_cash',
  'on_site_card_terminal',
  'on_site_terminal',
  'on_site_pix',
  'on_site_other',
]);
/** Contas do livro que o estabelecimento e os profissionais têm a receber do PSP (sinal negativo = devido). */
const PAYABLE_ACCOUNTS = ['merchant_payable', 'professional_payable', 'professional_pending'];
/** Contas debitadas em `refund_settled` que reduzem o valor a receber do estabelecimento/profissional. */
const REFUND_REVERSAL_ACCOUNTS = [...PAYABLE_ACCOUNTS, 'payee_payout_debt'];
/** Contas do livro que registram retenção/perda de chargeback (`chargebacks.ts`). */
const CHARGEBACK_IMPACT_ACCOUNTS = ['chargeback_reserve', 'chargeback_loss'];
const MAX_ROWS = 10_000;

export interface FinanceSummaryInput {
  /** Primeiro dia do período (inclusive), AAAA-MM-DD. */
  readonly from: string;
  /** Último dia do período (inclusive), AAAA-MM-DD. */
  readonly to: string;
  /** Filiais visíveis: `null` = todas (Proprietário); lista = escopo do Gerente (REQ-PAG-071). */
  readonly branchIds: readonly string[] | null;
}

export interface FinanceTotals {
  readonly received_cents: bigint;
  readonly to_receive_cents: bigint;
  readonly psp_fees_cents: bigint;
  readonly koovela_fees_cents: bigint;
  readonly refunds_cents: bigint;
  readonly chargebacks_cents: bigint;
  readonly payments: number;
}

export interface FinanceSplitPart {
  readonly party: string;
  readonly amount_cents: bigint;
  readonly status: string;
}

export interface FinancePaymentRow {
  readonly payment_id: string;
  readonly appointment_id: string;
  readonly created_at: string;
  readonly branch_id: string | null;
  readonly method: string;
  readonly kind: string;
  readonly state: string;
  readonly amount_cents: bigint;
  readonly psp_fee_cents: bigint;
  readonly koovela_fee_cents: bigint;
  readonly refunded_cents: bigint;
  readonly split: readonly FinanceSplitPart[];
}

export interface FinanceSummary {
  readonly from: string;
  readonly to: string;
  readonly totals: FinanceTotals;
  readonly by_method: readonly ({ readonly method: string } & FinanceTotals)[];
  readonly by_branch: readonly ({ readonly branch_id: string | null } & FinanceTotals)[];
  readonly payments: readonly FinancePaymentRow[];
  readonly truncated: boolean;
}

function emptyTotals(): { -readonly [K in keyof FinanceTotals]: FinanceTotals[K] } {
  return {
    received_cents: 0n,
    to_receive_cents: 0n,
    psp_fees_cents: 0n,
    koovela_fees_cents: 0n,
    refunds_cents: 0n,
    chargebacks_cents: 0n,
    payments: 0,
  };
}

function bounds(input: FinanceSummaryInput): { readonly start: Date; readonly end: Date } {
  const start = new Date(`${input.from}T00:00:00.000Z`);
  const end = new Date(new Date(`${input.to}T00:00:00.000Z`).getTime() + DAY_MS);
  return { start, end };
}

function chunk<T>(items: readonly T[], size = 500): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Resumo financeiro do estabelecimento (P21; REQ-PAG-070): recebido, a receber, taxas (PSP e Koovela),
 * estornos e chargebacks por período, meio e filial, com o split de cada pagamento.
 * - Recebido: pagamentos aprovados no período (online e no local), pelo valor bruto.
 * - A receber: saldo das contas a pagar do livro (estabelecimento e profissionais) desses pagamentos, já
 *   descontados taxas, estornos e chargebacks; o repasse do PSP ainda não é lançado no livro.
 * - Estornos: estornos liquidados no período; chargebacks: abertos no período.
 */
export async function financeSummary(db: Db, input: FinanceSummaryInput): Promise<FinanceSummary> {
  const { start, end } = bounds(input);
  if (input.branchIds !== null && input.branchIds.length === 0) {
    return {
      from: input.from,
      to: input.to,
      totals: emptyTotals(),
      by_method: [],
      by_branch: [],
      payments: [],
      truncated: false,
    };
  }

  let q = db
    .selectFrom('payments_payment')
    .select([
      'id',
      'appointment_id',
      'appointment_ref',
      'created_at',
      'branch_id',
      'method',
      'kind',
      'state',
      'amount_cents',
      'psp_fee_cents',
    ])
    .where('state', 'in', RECEIVED_STATES)
    .where('voided_at', 'is', null)
    .where('created_at', '>=', start)
    .where('created_at', '<', end);
  if (input.branchIds !== null) q = q.where('branch_id', 'in', [...input.branchIds]);
  const rows = await q
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .limit(MAX_ROWS + 1)
    .execute();
  const truncated = rows.length > MAX_ROWS;
  const payments = rows.slice(0, MAX_ROWS);
  const ids = payments.map((p) => String(p.id));

  const splitByPayment = new Map<string, FinanceSplitPart[]>();
  const payableByPayment = new Map<string, bigint>();
  const refundsByPayment = new Map<string, bigint>();
  for (const part of chunk(ids)) {
    const parts = await db
      .selectFrom('payments_split as s')
      .innerJoin('payments_split_part as p', 'p.split_id', 's.id')
      .select(['s.payment_id', 'p.party', 'p.amount_cents', 'p.status'])
      .where('s.payment_id', 'in', part)
      .orderBy('s.payment_id')
      .orderBy('p.party')
      .execute();
    for (const r of parts) {
      const list = splitByPayment.get(r.payment_id) ?? [];
      list.push({ party: r.party, amount_cents: BigInt(r.amount_cents), status: r.status });
      splitByPayment.set(r.payment_id, list);
    }
    const payables = await db
      .selectFrom('payments_journal as j')
      .innerJoin('payments_posting as p', 'p.journal_id', 'j.id')
      .select(['j.reference_id', 'p.amount_cents'])
      .where('j.reference_id', 'in', part)
      .where('p.account_code', 'in', PAYABLE_ACCOUNTS)
      .execute();
    for (const r of payables) {
      payableByPayment.set(
        r.reference_id,
        (payableByPayment.get(r.reference_id) ?? 0n) + BigInt(r.amount_cents),
      );
    }

    // Deduct settled refund and chargeback ledger reversals linked to these payments (no double-subtraction
    // when a refund row has no journal entry, preserving reconciliation.int.test.ts).
    const refundReversals = await db
      .selectFrom('payments_refund as r')
      .innerJoin('payments_journal as j', 'j.reference_id', 'r.id')
      .innerJoin('payments_posting as p', 'p.journal_id', 'j.id')
      .select(['r.payment_id', 'p.amount_cents'])
      .where('r.payment_id', 'in', part)
      .where('r.state', '=', 'settled')
      .where('j.kind', '=', 'refund_settled')
      .where('p.account_code', 'in', REFUND_REVERSAL_ACCOUNTS)
      .execute();
    for (const r of refundReversals) {
      payableByPayment.set(
        r.payment_id,
        (payableByPayment.get(r.payment_id) ?? 0n) + BigInt(r.amount_cents),
      );
    }

    // `chargebacks.ts` lança `chargeback_opened` (+reserve / -psp_receivable), `chargeback_won`
    // (-reserve / +psp_receivable) e `chargeback_lost` (-reserve / +loss). Somando `chargeback_reserve`
    // + `chargeback_loss`: opened = +cb, won = 0 (reverte), lost = +cb (permanece abatido).
    const chargebackReversals = await db
      .selectFrom('payments_chargeback as c')
      .innerJoin('payments_journal as j', 'j.reference_id', 'c.id')
      .innerJoin('payments_posting as p', 'p.journal_id', 'j.id')
      .select(['c.payment_id', 'p.amount_cents'])
      .where('c.payment_id', 'in', part)
      .where('j.kind', 'in', ['chargeback_opened', 'chargeback_won', 'chargeback_lost'])
      .where('p.account_code', 'in', CHARGEBACK_IMPACT_ACCOUNTS)
      .execute();
    for (const r of chargebackReversals) {
      payableByPayment.set(
        r.payment_id,
        (payableByPayment.get(r.payment_id) ?? 0n) + BigInt(r.amount_cents),
      );
    }
  }

  // Estornos e chargebacks do período, dos pagamentos visíveis (qualquer data de pagamento).
  let refundQ = db
    .selectFrom('payments_refund as r')
    .innerJoin('payments_payment as p', 'p.id', 'r.payment_id')
    .select(['r.payment_id', 'r.amount_cents', 'p.method', 'p.branch_id'])
    .where('r.state', '=', 'settled')
    .where('r.created_at', '>=', start)
    .where('r.created_at', '<', end);
  if (input.branchIds !== null) refundQ = refundQ.where('p.branch_id', 'in', [...input.branchIds]);
  const refunds = await refundQ.execute();
  for (const r of refunds)
    refundsByPayment.set(
      r.payment_id,
      (refundsByPayment.get(r.payment_id) ?? 0n) + BigInt(r.amount_cents),
    );

  let cbQ = db
    .selectFrom('payments_chargeback as c')
    .innerJoin('payments_payment as p', 'p.id', 'c.payment_id')
    .select(['c.amount_cents', 'p.method', 'p.branch_id'])
    .where('c.created_at', '>=', start)
    .where('c.created_at', '<', end);
  if (input.branchIds !== null) cbQ = cbQ.where('p.branch_id', 'in', [...input.branchIds]);
  const chargebacks = await cbQ.execute();

  const totals = emptyTotals();
  const byMethod = new Map<string, ReturnType<typeof emptyTotals>>();
  const byBranch = new Map<string | null, ReturnType<typeof emptyTotals>>();
  const bucket = <K>(m: Map<K, ReturnType<typeof emptyTotals>>, k: K) => {
    let t = m.get(k);
    if (!t) m.set(k, (t = emptyTotals()));
    return t;
  };
  const add = (
    method: string,
    branch: string | null,
    fn: (t: ReturnType<typeof emptyTotals>) => void,
  ) => {
    fn(totals);
    fn(bucket(byMethod, method));
    fn(bucket(byBranch, branch));
  };

  const out: FinancePaymentRow[] = payments.map((p) => {
    const id = String(p.id);
    const split = splitByPayment.get(id) ?? [];
    const koovela = split
      .filter((s) => KOOVELA_PARTIES.has(s.party))
      .reduce((a, s) => a + s.amount_cents, 0n);
    const amount = BigInt(p.amount_cents);
    const pspFee = BigInt(p.psp_fee_cents ?? 0);
    const isOnSite = ON_SITE_METHODS.has(String(p.method));
    const payable = isOnSite ? 0n : -(payableByPayment.get(id) ?? 0n);
    const branch = p.branch_id ?? null;
    add(p.method, branch, (t) => {
      t.received_cents += amount;
      t.psp_fees_cents += pspFee;
      t.koovela_fees_cents += koovela;
      t.to_receive_cents += payable > 0n ? payable : 0n;
      t.payments += 1;
    });
    return {
      payment_id: id,
      appointment_id: appointmentOf(p),
      created_at: (p.created_at instanceof Date
        ? p.created_at
        : new Date(String(p.created_at))
      ).toISOString(),
      branch_id: branch,
      method: p.method,
      kind: p.kind,
      state: p.state,
      amount_cents: amount,
      psp_fee_cents: pspFee,
      koovela_fee_cents: koovela,
      refunded_cents: refundsByPayment.get(id) ?? 0n,
      split,
    };
  });
  for (const r of refunds)
    add(r.method, r.branch_id ?? null, (t) => (t.refunds_cents += BigInt(r.amount_cents)));
  for (const c of chargebacks)
    add(c.method, c.branch_id ?? null, (t) => (t.chargebacks_cents += BigInt(c.amount_cents)));

  return {
    from: input.from,
    to: input.to,
    totals,
    by_method: [...byMethod.entries()]
      .map(([method, t]) => ({ method, ...t }))
      .sort((a, b) => a.method.localeCompare(b.method)),
    by_branch: [...byBranch.entries()]
      .map(([branch_id, t]) => ({ branch_id, ...t }))
      .sort((a, b) => String(a.branch_id).localeCompare(String(b.branch_id))),
    payments: out,
    truncated,
  };
}

const METHOD_LABEL: Readonly<Record<string, string>> = {
  pix: 'Pix',
  card: 'Cartão',
  credit_card: 'Cartão de crédito',
  debit_card: 'Cartão de débito',
  cash: 'Dinheiro',
  pos: 'Maquininha',
  on_site_cash: 'Dinheiro (no local)',
  on_site_card_terminal: 'Maquininha (no local)',
  on_site_terminal: 'Maquininha (no local)',
  on_site_pix: 'Pix (no local)',
  on_site_other: 'Outro (no local)',
};

const reais = (cents: bigint) => Number(cents) / 100;

/** Planilha do resumo (P21, "exportar planilha"): abas Resumo, Por meio, Por filial e Pagamentos, em reais. */
export async function financeSummaryXlsx(summary: FinanceSummary): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const money = '#,##0.00';
  const totalsColumns = [
    { header: 'Recebido (R$)', key: 'received' },
    { header: 'A receber (R$)', key: 'to_receive' },
    { header: 'Taxas do PSP (R$)', key: 'psp_fees' },
    { header: 'Taxas Koovela (R$)', key: 'koovela_fees' },
    { header: 'Estornos (R$)', key: 'refunds' },
    { header: 'Chargebacks (R$)', key: 'chargebacks' },
    { header: 'Pagamentos', key: 'payments' },
  ];
  const totalsRow = (t: FinanceTotals) => ({
    received: reais(t.received_cents),
    to_receive: reais(t.to_receive_cents),
    psp_fees: reais(t.psp_fees_cents),
    koovela_fees: reais(t.koovela_fees_cents),
    refunds: reais(t.refunds_cents),
    chargebacks: reais(t.chargebacks_cents),
    payments: t.payments,
  });
  const sheet = (name: string, first: { header: string; key: string }[]) => {
    const ws = wb.addWorksheet(name);
    ws.columns = [...first, ...totalsColumns].map((c) => ({ ...c, width: 20 }));
    for (const c of totalsColumns.slice(0, 6)) ws.getColumn(c.key).numFmt = money;
    return ws;
  };

  sheet('Resumo', [{ header: 'Período', key: 'period' }]).addRow({
    period: `${summary.from} a ${summary.to}`,
    ...totalsRow(summary.totals),
  });
  const wm = sheet('Por meio', [{ header: 'Meio', key: 'method' }]);
  for (const m of summary.by_method)
    wm.addRow({ method: METHOD_LABEL[m.method] ?? m.method, ...totalsRow(m) });
  const wb2 = sheet('Por filial', [{ header: 'Filial', key: 'branch' }]);
  for (const b of summary.by_branch)
    wb2.addRow({ branch: b.branch_id ?? 'Sem filial', ...totalsRow(b) });

  const wp = wb.addWorksheet('Pagamentos');
  wp.columns = [
    { header: 'Data', key: 'created_at', width: 22 },
    { header: 'Pagamento', key: 'payment_id', width: 30 },
    { header: 'Agendamento', key: 'appointment_id', width: 38 },
    { header: 'Filial', key: 'branch_id', width: 38 },
    { header: 'Meio', key: 'method', width: 18 },
    { header: 'Tipo', key: 'kind', width: 12 },
    { header: 'Situação', key: 'state', width: 18 },
    { header: 'Valor (R$)', key: 'amount', width: 14 },
    { header: 'Taxa do PSP (R$)', key: 'psp_fee', width: 16 },
    { header: 'Taxa Koovela (R$)', key: 'koovela_fee', width: 16 },
    { header: 'Estornado (R$)', key: 'refunded', width: 14 },
    { header: 'Split', key: 'split', width: 40 },
  ];
  for (const k of ['amount', 'psp_fee', 'koovela_fee', 'refunded']) wp.getColumn(k).numFmt = money;
  for (const p of summary.payments) {
    wp.addRow({
      created_at: p.created_at,
      payment_id: p.payment_id,
      appointment_id: p.appointment_id,
      branch_id: p.branch_id ?? '',
      method: METHOD_LABEL[p.method] ?? p.method,
      kind: p.kind,
      state: p.state,
      amount: reais(p.amount_cents),
      psp_fee: reais(p.psp_fee_cents),
      koovela_fee: reais(p.koovela_fee_cents),
      refunded: reais(p.refunded_cents),
      split: p.split
        .map((s) => `${s.party}: ${reais(s.amount_cents).toFixed(2)} (${s.status})`)
        .join('; '),
    });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
