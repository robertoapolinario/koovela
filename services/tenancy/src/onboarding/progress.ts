import type { Kysely } from 'kysely';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { TenantSchemaDb } from '../db.ts';
import { readinessOf } from '../business/readiness.ts';

/**
 * Progresso do onboarding (spec 005; REQ-NEG-012/013/015; data-model.md `tenancy_onboarding_progress.steps`):
 * salvo no servidor a cada passo e retomado em qualquer aparelho. Passos: conta e negócio; filiais (só
 * rede; no autônomo a filial única é automática); serviços (006); horários e equipe (007); recebedor,
 * KYC e NFS-e (012/017, opcional para publicar).
 */
export const STEPS = ['account', 'business', 'branches', 'services', 'hours_team', 'payee_kyc_nfse'] as const;
export type Step = (typeof STEPS)[number];
export type StepState = 'done' | 'pending' | 'optional';

export function initialSteps(path: 'solo' | 'network'): Record<Step, StepState> {
  return { account: 'done', business: 'done', branches: path === 'solo' ? 'done' : 'pending', services: 'pending', hours_team: 'pending', payee_kyc_nfse: 'optional' };
}

export const nextStep = (steps: Record<Step, StepState>): Step | 'done' => STEPS.find((s) => steps[s] === 'pending') ?? 'done';

export async function saveProgress(trx: Kysely<TenantSchemaDb>, tenantId: string, path: 'solo' | 'network', steps: Record<Step, StepState>): Promise<void> {
  const json = JSON.stringify(steps);
  await trx
    .insertInto('tenancy_onboarding_progress')
    .values({ tenant_id: uuidToBin(tenantId), path, steps: json, current_step: nextStep(steps) })
    .onDuplicateKeyUpdate({ steps: json, current_step: nextStep(steps), updated_at: new Date() })
    .execute();
}

/** Lê o progresso e completa com o que a prontidão já sabe (serviço e horário vêm de eventos). */
export async function readProgress(tenant: Kysely<TenantSchemaDb>, tenantId: string): Promise<{ path: 'solo' | 'network'; steps: Record<Step, StepState>; current_step: Step | 'done' } | null> {
  const p = await tenant.selectFrom('tenancy_onboarding_progress').selectAll().where('tenant_id', '=', uuidToBin(tenantId)).executeTakeFirst();
  if (!p) return null;
  const steps = { ...(typeof p.steps === 'string' ? JSON.parse(p.steps) : p.steps) } as Record<Step, StepState>;
  const biz = await tenant.selectFrom('tenancy_business').select('business_id').orderBy('created_at').executeTakeFirst();
  if (biz) {
    const r = await readinessOf(tenant, binToUuid(biz.business_id));
    const done = (k: string) => r.requirements.find((x) => x.key === k)?.state === 'done';
    if (done('service_published')) steps.services = 'done';
    if (done('professional_with_hours')) steps.hours_team = 'done';
    if (done('kyc_approved')) steps.payee_kyc_nfse = 'done';
  }
  if (p.path === 'network') {
    const anyBranch = await tenant.selectFrom('tenancy_branch').select('branch_id').executeTakeFirst();
    if (anyBranch) steps.branches = 'done';
  }
  return { path: p.path, steps, current_step: nextStep(steps) };
}
