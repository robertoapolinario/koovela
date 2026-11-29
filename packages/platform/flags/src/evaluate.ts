import { createHash } from 'node:crypto';
import type { EvaluationContext, FlagConfig } from './types.ts';

/**
 * Avaliação de uma flag (spec 004, T034; REQ-FLG-002/003; data-model.md §3, precedência):
 *   interruptor desligado > exclusão > inclusão > vertical > porcentagem > padrão do ambiente.
 * Sem tenant, só o interruptor e o padrão. A porcentagem é determinística:
 *   bucket = SHA-256(flag_key ‖ salt ‖ tenant_id) mod 10000 — o mesmo tenant fica sempre no mesmo grupo
 *   enquanto o salt não muda.
 */
export function bucketOf(flagKey: string, salt: string, tenantId: string): number {
  const h = createHash('sha256').update(flagKey).update('\u0000').update(salt).update('\u0000').update(tenantId).digest();
  return h.readUInt32BE(0) % 10_000;
}

export function evaluate(flagKey: string, config: FlagConfig, ctx: EvaluationContext = {}): boolean {
  if (config.kill_switch_off) return false;
  const tenant = ctx.tenantId ?? null;
  if (!tenant) return config.default;
  if (config.exclude?.includes(tenant)) return false;
  if (config.include?.includes(tenant)) return true;
  if (ctx.vertical && config.verticals?.includes(ctx.vertical)) return true;
  if (config.percentage && config.percentage > 0 && bucketOf(flagKey, config.salt ?? '', tenant) < config.percentage) return true;
  return config.default;
}

/** Quantos tenants a regra liga, para a prévia antes de salvar (REQ-FLG-008). */
export function affectedTenants(flagKey: string, config: FlagConfig, tenants: readonly { readonly tenantId: string; readonly vertical?: string | null }[]): number {
  return tenants.filter((t) => evaluate(flagKey, config, t)).length;
}
