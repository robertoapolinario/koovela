export interface ComputeSplitInput {
  readonly gross_cents: bigint;
  readonly psp_fee_cents: bigint;
  readonly take_rate_bps: number;
  readonly booking_fee_cents: bigint;
  readonly professional_commission_cents: bigint;
  readonly is_health: boolean;
}

export type ComputeSplitResult =
  | {
      readonly ok: true;
      readonly net_cents: bigint;
      readonly koovela_cents: bigint;
      readonly professional_cents: bigint;
      readonly business_cents: bigint;
    }
  | {
      readonly ok: false;
      readonly error: 'split_exceeds_net';
    };

export function computeSplit(input: ComputeSplitInput): ComputeSplitResult {
  if (input.gross_cents <= 0n) {
    return { ok: true, net_cents: 0n, koovela_cents: 0n, professional_cents: 0n, business_cents: 0n };
  }
  const net = input.gross_cents - input.psp_fee_cents;
  if (net <= 0n) {
    return { ok: true, net_cents: 0n, koovela_cents: 0n, professional_cents: 0n, business_cents: 0n };
  }

  const takeRate = (net * BigInt(input.take_rate_bps)) / 10_000n;
  const koovela = takeRate + input.booking_fee_cents;
  const professional = input.is_health ? 0n : input.professional_commission_cents;

  if (koovela + professional > net) {
    return { ok: false, error: 'split_exceeds_net' };
  }

  const business = net - koovela - professional;
  return {
    ok: true,
    net_cents: net,
    koovela_cents: koovela,
    professional_cents: professional,
    business_cents: business,
  };
}
