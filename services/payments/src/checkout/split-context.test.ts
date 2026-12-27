import { money } from '@koovela/platform-money';
import { AppError } from '@koovela/platform-errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { httpWorkforceCommissionClient, type CommissionQuoteInput, type CommissionQuoteResult } from '../clients/workforce.ts';
import { resolveCheckoutSplitPlan } from './split-context.ts';

function makeFakeDbs(opts: {
  readonly businessPayee?: { id: string; psp_recipient_ref: string; state: string };
  readonly professionalPayee?: { id: string; psp_recipient_ref: string; state: string } | undefined;
}) {
  const defaultFee = {
    id: 'fee_v1',
    take_rate_bps: 500, // 5%
    booking_fee_cents: '100', // R$ 1,00
    idle_fee_bps: 0,
    valid_from: new Date('2026-01-01T00:00:00Z'),
    approved_by_first: 'admin-1',
    approved_by_second: 'admin-2',
    created_at: new Date('2026-01-01T00:00:00Z'),
  };
  const platformDb = {
    selectFrom: (table: string) => {
      if (table !== 'payments_fee_config_version') throw new Error(`unexpected platform table: ${table}`);
      const chain = {
        selectAll: () => chain,
        select: () => chain,
        where: () => chain,
        whereRef: () => chain,
        orderBy: () => chain,
        limit: () => chain,
        executeTakeFirst: async () => defaultFee,
        execute: async () => [defaultFee],
      };
      return chain;
    },
  };

  const tenantDb = {
    selectFrom: (table: string) => {
      if (table !== 'payments_payee') throw new Error(`unexpected tenant table: ${table}`);
      let queriedLevel: string | undefined;
      const chain = {
        select: () => chain,
        where: (colOrFn: unknown, _op?: unknown, val?: unknown) => {
          if (colOrFn === 'level' && typeof val === 'string') {
            queriedLevel = val;
          }
          return chain;
        },
        orderBy: () => chain,
        limit: () => chain,
        executeTakeFirst: async () => {
          if (queriedLevel === 'business') {
            return (
              opts.businessPayee ?? {
                id: 'pay_biz_1',
                psp_recipient_ref: 'rcp_biz_1',
                state: 'active',
              }
            );
          }
          if (queriedLevel === 'professional') {
            return opts.professionalPayee;
          }
          return undefined;
        },
      };
      return chain;
    },
  };

  return { tenantDb: tenantDb as never, platformDb: platformDb as never };
}

const TENANT = '01900000-0000-7000-8000-0000000000a1';
const BIZ = '01900000-0000-7000-8000-0000000000b1';
const PRO = '01900000-0000-7000-8000-0000000000d1';
const SVC = '01900000-0000-7000-8000-0000000000e1';

describe('resolveCheckoutSplitPlan — comissão real (T023 / D17 / D68)', () => {
  it('aplica comissão real e envia parte do profissional ao PSP quando tem recebedor ativo', async () => {
    const dbs = makeFakeDbs({
      professionalPayee: { id: 'pay_pro_1', psp_recipient_ref: 'rcp_pro_1', state: 'active' },
    });
    const quoteSpy = vi.fn<
      (input: Omit<CommissionQuoteInput, 'tenantId'>) => Promise<CommissionQuoteResult | null>
    >(async () => ({
      baseCents: 10_000n,
      commissionCents: 4_000n,
      ownerShareCents: 6_000n,
      ruleVersionId: 'rule-v1',
      settingsVersionId: 'set-v1',
    }));

    const plan = await resolveCheckoutSplitPlan(
      { ...dbs, koovelaRecipientRef: 'rcp_koovela', quoteCommission: quoteSpy },
      {
        businessId: BIZ,
        amountCents: 10_000n,
        totalAmountCents: 10_000n,
        fullPriceCents: 10_000n,
        professionalId: PRO,
        serviceId: SVC,
        commissionRuleVersionId: 'rule-v1',
        commissionSettingsVersionId: 'set-v1',
      },
    );

    expect(plan).not.toBeNull();
    expect(quoteSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        professionalId: PRO,
        serviceId: SVC,
        fullPriceCents: 10_000n,
        discountCents: 0n,
        ruleVersionId: 'rule-v1',
        settingsVersionId: 'set-v1',
      }),
    );

    // Koovela: 5% (500) + R$ 1,00 (100) = 600; Pro: 4000; Biz: 10000 - 4600 = 5400
    expect(plan!.pspSplits).toEqual([
      { pspRecipientRef: 'rcp_koovela', amountCents: money(600n) },
      { pspRecipientRef: 'rcp_pro_1', amountCents: money(4_000n) },
      { pspRecipientRef: 'rcp_biz_1', amountCents: money(5_400n) },
    ]);
    expect(plan!.pspSplits.reduce((a, s) => a + s.amountCents.cents, 0n)).toBe(10_000n);
    expect(plan!.splitInput).toMatchObject({
      professionalId: PRO,
      professionalHasActivePayee: true,
      professionalPayeeId: 'pay_pro_1',
      commissionCents: money(4_000n),
      commissionRuleVersionId: 'rule-v1',
    });
  });

  it('mantém parte do profissional no recebedor do negócio (pending_professional) quando não há recebedor ativo', async () => {
    const dbs = makeFakeDbs({ professionalPayee: undefined });
    const plan = await resolveCheckoutSplitPlan(
      {
        ...dbs,
        koovelaRecipientRef: 'rcp_koovela',
        quoteCommission: async () => ({
          baseCents: 10_000n,
          commissionCents: 3_500n,
          ownerShareCents: 6_500n,
          ruleVersionId: 'rule-v2',
          settingsVersionId: 'set-v1',
        }),
      },
      {
        businessId: BIZ,
        amountCents: 10_000n,
        professionalId: PRO,
        serviceId: SVC,
      },
    );

    expect(plan).not.toBeNull();
    // Koovela: 600; Biz recebe sua parte (5900) + parte pendente do profissional (3500) = 9400
    expect(plan!.pspSplits).toEqual([
      { pspRecipientRef: 'rcp_koovela', amountCents: money(600n) },
      { pspRecipientRef: 'rcp_biz_1', amountCents: money(9_400n) },
    ]);
    expect(plan!.pspSplits.reduce((a, s) => a + s.amountCents.cents, 0n)).toBe(10_000n);
    expect(plan!.splitInput).toMatchObject({
      professionalId: PRO,
      professionalHasActivePayee: false,
      commissionCents: money(3_500n),
      commissionRuleVersionId: 'rule-v2',
    });
    expect(plan!.splitInput.professionalPayeeId).toBeUndefined();
  });

  it('calcula comissão proporcional no sinal (D68) com divisão inteira bigint e soma exata', async () => {
    const dbs = makeFakeDbs({
      professionalPayee: { id: 'pay_pro_1', psp_recipient_ref: 'rcp_pro_1', state: 'active' },
    });
    // Total: 10.000 centavos, comissão cheia: 3.333 centavos, sinal: 3.000 centavos
    // Proporcional: (3333 * 3000) / 10000 = 999 centavos (floor inteiro)
    const plan = await resolveCheckoutSplitPlan(
      {
        ...dbs,
        koovelaRecipientRef: 'rcp_koovela',
        quoteCommission: async () => ({
          baseCents: 10_000n,
          commissionCents: 3_333n,
          ownerShareCents: 6_667n,
          ruleVersionId: 'rule-v3',
          settingsVersionId: 'set-v1',
        }),
      },
      {
        businessId: BIZ,
        amountCents: 3_000n,
        totalAmountCents: 10_000n,
        fullPriceCents: 10_000n,
        professionalId: PRO,
        serviceId: SVC,
      },
    );

    expect(plan).not.toBeNull();
    // Koovela sobre sinal 3000: 5% (150) + 100 = 250; Pro: 999; Biz: 3000 - 250 - 999 = 1751
    expect(plan!.pspSplits).toEqual([
      { pspRecipientRef: 'rcp_koovela', amountCents: money(250n) },
      { pspRecipientRef: 'rcp_pro_1', amountCents: money(999n) },
      { pspRecipientRef: 'rcp_biz_1', amountCents: money(1_751n) },
    ]);
    expect(plan!.pspSplits.reduce((a, s) => a + s.amountCents.cents, 0n)).toBe(3_000n);
    expect(plan!.splitInput.commissionCents).toEqual(money(999n));
  });

  it('encaminha desconto de fidelidade ou campanha para quoteCommission (D17) e recusa os dois juntos', async () => {
    const dbs = makeFakeDbs({
      professionalPayee: { id: 'pay_pro_1', psp_recipient_ref: 'rcp_pro_1', state: 'active' },
    });
    const quoteSpy = vi.fn<
      (input: Omit<CommissionQuoteInput, 'tenantId'>) => Promise<CommissionQuoteResult | null>
    >(async ({ fullPriceCents, discountCents }) => ({
      baseCents: fullPriceCents - discountCents,
      commissionCents: ((fullPriceCents - discountCents) * 4_000n) / 10_000n,
      ownerShareCents: fullPriceCents - discountCents - ((fullPriceCents - discountCents) * 4_000n) / 10_000n,
      ruleVersionId: 'rule-d17',
      settingsVersionId: 'set-discounted',
    }));

    const planLoyalty = await resolveCheckoutSplitPlan(
      { ...dbs, koovelaRecipientRef: 'rcp_koovela', quoteCommission: quoteSpy },
      {
        businessId: BIZ,
        amountCents: 8_000n,
        totalAmountCents: 8_000n,
        fullPriceCents: 10_000n,
        loyaltyDiscountCents: 2_000n,
        professionalId: PRO,
        serviceId: SVC,
      },
    );
    expect(quoteSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ fullPriceCents: 10_000n, discountCents: 2_000n }),
    );
    expect(planLoyalty!.splitInput.commissionCents).toEqual(money(3_200n));
    expect(planLoyalty!.pspSplits.reduce((a, s) => a + s.amountCents.cents, 0n)).toBe(8_000n);

    const planCampaign = await resolveCheckoutSplitPlan(
      { ...dbs, koovelaRecipientRef: 'rcp_koovela', quoteCommission: quoteSpy },
      {
        businessId: BIZ,
        amountCents: 7_000n,
        totalAmountCents: 7_000n,
        fullPriceCents: 10_000n,
        campaignDiscountCents: 3_000n,
        professionalId: PRO,
        serviceId: SVC,
      },
    );
    expect(quoteSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ fullPriceCents: 10_000n, discountCents: 3_000n }),
    );
    expect(planCampaign!.splitInput.commissionCents).toEqual(money(2_800n));
    expect(planCampaign!.pspSplits.reduce((a, s) => a + s.amountCents.cents, 0n)).toBe(7_000n);

    await expect(
      resolveCheckoutSplitPlan(
        { ...dbs, koovelaRecipientRef: 'rcp_koovela', quoteCommission: quoteSpy },
        {
          businessId: BIZ,
          amountCents: 5_000n,
          fullPriceCents: 10_000n,
          loyaltyDiscountCents: 2_000n,
          campaignDiscountCents: 3_000n,
          professionalId: PRO,
          serviceId: SVC,
        },
      ),
    ).rejects.toMatchObject({ code: 'payments.mutually_exclusive_discount', status: 422 });
  });

  it('usa comissão zero com segurança sem profissional, sem serviço ou sem regra cadastrada', async () => {
    const dbs = makeFakeDbs({ professionalPayee: undefined });
    const quoteMissing = vi.fn(async () => null);

    const noPro = await resolveCheckoutSplitPlan(
      { ...dbs, koovelaRecipientRef: 'rcp_koovela', quoteCommission: quoteMissing },
      { businessId: BIZ, amountCents: 10_000n, serviceId: SVC },
    );
    expect(quoteMissing).not.toHaveBeenCalled();
    expect(noPro!.splitInput.commissionCents).toBeUndefined();
    expect(noPro!.pspSplits.reduce((a, s) => a + s.amountCents.cents, 0n)).toBe(10_000n);

    const noRule = await resolveCheckoutSplitPlan(
      { ...dbs, koovelaRecipientRef: 'rcp_koovela', quoteCommission: quoteMissing },
      { businessId: BIZ, amountCents: 10_000n, professionalId: PRO, serviceId: SVC },
    );
    expect(quoteMissing).toHaveBeenCalledTimes(1);
    expect(noRule!.splitInput.commissionCents).toBeUndefined();
    expect(noRule!.pspSplits).toEqual([
      { pspRecipientRef: 'rcp_koovela', amountCents: money(600n) },
      { pspRecipientRef: 'rcp_biz_1', amountCents: money(9_400n) },
    ]);
  });

  it('ignora comissão e não chama quoteCommission na vertical de saúde (REQ-PAG-046)', async () => {
    const dbs = makeFakeDbs({
      professionalPayee: { id: 'pay_pro_1', psp_recipient_ref: 'rcp_pro_1', state: 'active' },
    });
    const quoteSpy = vi.fn(async () => ({
      baseCents: 10_000n,
      commissionCents: 4_000n,
      ownerShareCents: 6_000n,
      ruleVersionId: 'rule-health',
      settingsVersionId: 'set-v1',
    }));

    const plan = await resolveCheckoutSplitPlan(
      {
        ...dbs,
        koovelaRecipientRef: 'rcp_koovela',
        isHealthBusiness: async () => true,
        quoteCommission: quoteSpy,
      },
      { businessId: BIZ, amountCents: 10_000n, professionalId: PRO, serviceId: SVC },
    );

    expect(quoteSpy).not.toHaveBeenCalled();
    // Saúde: Koovela fica só com booking fee (100), negócio com 9900
    expect(plan!.pspSplits).toEqual([
      { pspRecipientRef: 'rcp_koovela', amountCents: money(100n) },
      { pspRecipientRef: 'rcp_biz_1', amountCents: money(9_900n) },
    ]);
    expect(plan!.pspSplits.reduce((a, s) => a + s.amountCents.cents, 0n)).toBe(10_000n);
  });
});

describe('httpWorkforceCommissionClient', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('retorna null sem token e em HTTP 404/422; devolve bigint em 200; lança 503 em 500', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);

    const noTokenClient = httpWorkforceCommissionClient({
      baseUrl: 'http://workforce.local',
      token: () => undefined,
    });
    expect(
      await noTokenClient.quoteCommission({
        tenantId: TENANT,
        professionalId: PRO,
        serviceId: SVC,
        fullPriceCents: 10_000n,
        discountCents: 0n,
      }),
    ).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    const client = httpWorkforceCommissionClient({
      baseUrl: 'http://workforce.local',
      token: () => 'svc-tok',
    });

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect(
      await client.quoteCommission({
        tenantId: TENANT,
        professionalId: PRO,
        serviceId: SVC,
        fullPriceCents: 10_000n,
        discountCents: 0n,
      }),
    ).toBeNull();

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          base: { amount_cents: 8000, currency: 'BRL' },
          commission: { amount_cents: 3200, currency: 'BRL' },
          owner_share: { amount_cents: 4800, currency: 'BRL' },
          rule_version_id: 'rule-1',
          settings_version_id: 'set-1',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const quote = await client.quoteCommission({
      tenantId: TENANT,
      professionalId: PRO,
      serviceId: SVC,
      fullPriceCents: 10_000n,
      discountCents: 2_000n,
      ruleVersionId: 'rule-1',
      settingsVersionId: 'set-1',
    });
    expect(quote).toEqual({
      baseCents: 8_000n,
      commissionCents: 3_200n,
      ownerShareCents: 4_800n,
      ruleVersionId: 'rule-1',
      settingsVersionId: 'set-1',
    });

    fetchMock.mockResolvedValueOnce(new Response('err', { status: 500 }));
    await expect(
      client.quoteCommission({
        tenantId: TENANT,
        professionalId: PRO,
        serviceId: SVC,
        fullPriceCents: 10_000n,
        discountCents: 0n,
      }),
    ).rejects.toBeInstanceOf(AppError);
  });
});
