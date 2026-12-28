import { computeRequiredDeposit } from '@koovela/domain-policy';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { PolicyPort, TenancyPort } from '../clients/index.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { resolveBusinessHealth } from './consequence.ts';
import { getNoShowCounter } from './counter.ts';
import { getActivePolicyVersionAt } from './versions.ts';

type FlagCheck = (ctx: { readonly tenantId?: string | undefined }) => boolean;

export interface LocalPolicyPortOptions {
  readonly spaces: () => SchedulingSpaces;
  /** Porta da `005` (`tenancy`): usada para ler `health_restrictions` e `health_deposit_cents` (D48). */
  readonly tenancy?: (() => TenancyPort | undefined) | undefined;
  /** `scheduling.policy` (010): desligada, a porta não responde e nada muda no agendamento. */
  readonly policyOn: FlagCheck;
  /** `payments.enabled` (012): desligada, o sinal não é exigido (o agendamento confirma direto, como hoje). */
  readonly paymentsOn: FlagCheck;
}

/**
 * Porta de política da 010 em produção (spec 012, T028). A política fica no próprio domínio de
 * agendamento, então a porta lê a versão vigente no schema do tenant e calcula o sinal pela regra do
 * domínio (`computeRequiredDeposit`: modo do serviço, exceções, faltas em 12 meses e na janela de 90 dias,
 * consumidor novo no negócio). Consumidor novo = nenhum agendamento concluído no negócio (REQ-POL-003).
 * Em saúde, a faixa do sinal da D48 ainda não é armazenada: o valor fica nulo, como no resto da 010.
 */
export function localPolicyPort(opts: LocalPolicyPortOptions): PolicyPort {
  return {
    async getActivePolicyVersion(input) {
      if (!opts.policyOn({ tenantId: input.tenantId })) return null;
      const tenant = opts.spaces().tenant(input.tenantId);
      const version = await getActivePolicyVersionAt(tenant, input.businessId, input.at);
      if (!version) return null;

      let depositCents = 0n;
      if (
        input.consumerId &&
        input.priceCents !== undefined &&
        opts.paymentsOn({ tenantId: input.tenantId })
      ) {
        const counter = await getNoShowCounter(
          tenant,
          input.businessId,
          input.consumerId,
          input.at,
        );
        const concluded = await tenant
          .selectFrom('scheduling_appointment')
          .select('appointment_id')
          .where('business_id', '=', uuidToBin(input.businessId))
          .where('consumer_id', '=', uuidToBin(input.consumerId))
          .where('state', '=', 'CONCLUIDO')
          .limit(1)
          .executeTakeFirst();
        const health = await resolveBusinessHealth(opts.tenancy?.(), input.tenantId, input.businessId);
        const deposit = computeRequiredDeposit(
          version,
          {
            service_id: input.itemId,
            consumer_id: input.consumerId,
            price_cents: input.priceCents,
            is_health: health.isHealth,
            health_deposit_cents: health.healthDepositCents,
            is_package: false,
          },
          {
            no_show_count_12m: counter.count_12m,
            has_recent_no_show_90d: counter.has_recent_90d,
            is_new_consumer: !concluded,
          },
        );
        depositCents = deposit.deposit_required ? deposit.deposit_cents : 0n;
      }

      return {
        policy_version_id: version.policy_version_id,
        requires_payment: depositCents > 0n,
        deposit_cents: depositCents > 0n ? depositCents : null,
        summary_text: version.display_text,
        free_cancel_until_hours: version.free_cancel_hours,
        no_show_tolerance_min: version.grace_minutes,
      };
    },
  };
}
