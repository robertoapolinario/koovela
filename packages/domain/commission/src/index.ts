/**
 * Cálculo puro e determinístico de comissão (spec 007, REQ-EQP-040..045, research R6..R9).
 * Sem I/O, sem banco, sempre em centavos inteiros (`bigint`) e pontos-base (0..10000).
 * Arredondamento `floor` envia sempre a fração excedente ao estabelecimento.
 */
export type CommissionBase = 'full' | 'discounted';
export type CommissionLevel = 'business' | 'professional' | 'service' | 'professional_service';

export interface CommissionSettingsInput {
  readonly base: CommissionBase;
  readonly deduct_payment_fees: boolean;
}

export interface CommissionRuleInput {
  readonly rule_id: string;
  readonly version_id: string;
  readonly level: CommissionLevel;
  readonly rate_bps: number;
  readonly owner_share_bps: number | null;
  readonly floor_cents: bigint | null;
  readonly cap_cents: bigint | null;
}

export interface CommissionRuleCandidate extends CommissionRuleInput {
  readonly professional_id: string | null;
  readonly service_id: string | null;
  readonly valid_from: Date;
  readonly valid_to: Date | null;
}

export interface CommissionCalcInput {
  readonly full_price_cents: bigint;
  readonly discount_cents: bigint;
  readonly payment_fees_cents?: bigint | undefined;
  readonly package_session?: { readonly total_cents: bigint; readonly sessions: number; readonly index: number } | undefined;
  readonly settings: CommissionSettingsInput;
  readonly rule: CommissionRuleInput;
}

export interface CommissionCalcResult {
  readonly base_cents: bigint;
  readonly commission_cents: bigint;
  readonly owner_share_cents: bigint;
  readonly floor_applied: boolean;
  readonly cap_applied: boolean;
}

function assertNonNegBigInt(value: bigint, label: string): bigint {
  if (typeof value !== 'bigint' || value < 0n) {
    throw new RangeError(`${label} deve ser bigint >= 0n (recebido: ${String(value)})`);
  }
  return value;
}

function assertBps(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 10_000) {
    throw new RangeError(`${label} deve estar entre 0 e 10000 pontos-base (recebido: ${value})`);
  }
  return value;
}

/** Valor bruto de uma sessão de pacote: divisão inteira com excedente na última sessão (soma exata = total). */
export function sessionGrossCents(totalCents: bigint, sessions: number, index: number): bigint {
  assertNonNegBigInt(totalCents, 'total_cents');
  if (!Number.isSafeInteger(sessions) || sessions < 1) throw new RangeError('sessions deve ser >= 1');
  if (!Number.isSafeInteger(index) || index < 1 || index > sessions) throw new RangeError('index fora de 1..sessions');
  const n = BigInt(sessions);
  const q = totalCents / n;
  const rem = totalCents % n;
  return index === sessions ? q + rem : q;
}

export function calculateCommission(input: CommissionCalcInput): CommissionCalcResult {
  assertBps(input.rule.rate_bps, 'rate_bps');
  if (input.rule.owner_share_bps !== null) assertBps(input.rule.owner_share_bps, 'owner_share_bps');
  if (input.rule.floor_cents !== null) assertNonNegBigInt(input.rule.floor_cents, 'floor_cents');
  if (input.rule.cap_cents !== null) assertNonNegBigInt(input.rule.cap_cents, 'cap_cents');
  if (input.rule.floor_cents !== null && input.rule.cap_cents !== null && input.rule.floor_cents > input.rule.cap_cents) {
    throw new RangeError('piso de comissão não pode ser maior que o teto');
  }

  const gross = input.package_session
    ? sessionGrossCents(input.package_session.total_cents, input.package_session.sessions, input.package_session.index)
    : assertNonNegBigInt(input.full_price_cents, 'full_price_cents');
  const discount = assertNonNegBigInt(input.discount_cents, 'discount_cents');
  const fees = assertNonNegBigInt(input.payment_fees_cents ?? 0n, 'payment_fees_cents');

  const afterDiscount = input.settings.base === 'discounted' ? (gross > discount ? gross - discount : 0n) : gross;
  const baseCents = input.settings.deduct_payment_fees ? (afterDiscount > fees ? afterDiscount - fees : 0n) : afterDiscount;

  let floorApplied = false;
  let capApplied = false;
  let commissionCents: bigint;
  let ownerShareCents: bigint;

  if (input.rule.owner_share_bps !== null) {
    // Arrendatário de estação: taxa do negócio por floor; sobra líquida fica com o arrendatário.
    let ownerBig = (baseCents * BigInt(input.rule.owner_share_bps)) / 10_000n;
    let proBig = baseCents - ownerBig;
    if (input.rule.floor_cents !== null && proBig < input.rule.floor_cents) {
      proBig = input.rule.floor_cents;
      floorApplied = true;
    }
    if (input.rule.cap_cents !== null && proBig > input.rule.cap_cents) {
      proBig = input.rule.cap_cents;
      capApplied = true;
    }
    ownerBig = baseCents > proBig ? baseCents - proBig : 0n;
    commissionCents = proBig;
    ownerShareCents = ownerBig;
  } else {
    let rawBig = (baseCents * BigInt(input.rule.rate_bps)) / 10_000n;
    if (input.rule.floor_cents !== null && rawBig < input.rule.floor_cents) {
      rawBig = input.rule.floor_cents;
      floorApplied = true;
    }
    if (input.rule.cap_cents !== null && rawBig > input.rule.cap_cents) {
      rawBig = input.rule.cap_cents;
      capApplied = true;
    }
    commissionCents = rawBig;
    ownerShareCents = baseCents > commissionCents ? baseCents - commissionCents : 0n;
  }

  return {
    base_cents: baseCents,
    commission_cents: commissionCents,
    owner_share_cents: ownerShareCents,
    floor_applied: floorApplied,
    cap_applied: capApplied,
  };
}

const RANK: Readonly<Record<CommissionLevel, number>> = {
  professional_service: 4,
  service: 3,
  professional: 2,
  business: 1,
};

/** Resolve a regra mais específica vigente no instante `at`: profissional+serviço > serviço > profissional > negócio. */
export function resolveCommissionRule<T extends CommissionRuleCandidate>(
  candidates: readonly T[],
  query: { readonly professional_id: string; readonly service_id: string; readonly at: Date },
): T | undefined {
  const atMs = query.at.getTime();
  const active = candidates.filter((r) => {
    if (r.valid_from.getTime() > atMs) return false;
    if (r.valid_to !== null && r.valid_to.getTime() <= atMs) return false;
    switch (r.level) {
      case 'professional_service':
        return r.professional_id === query.professional_id && r.service_id === query.service_id;
      case 'service':
        return r.service_id === query.service_id && r.professional_id === null;
      case 'professional':
        return r.professional_id === query.professional_id && r.service_id === null;
      case 'business':
        return r.professional_id === null && r.service_id === null;
    }
  });
  active.sort((a, b) => RANK[b.level] - RANK[a.level] || b.valid_from.getTime() - a.valid_from.getTime());
  return active[0];
}
