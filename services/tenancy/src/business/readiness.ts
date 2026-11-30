import type { Kysely } from 'kysely';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { TenantSchemaDb } from '../db.ts';

/**
 * Requisitos de publicação (spec 005, T025; research R4; REQ-NEG-015/016; data-model.md
 * `tenancy_publication_readiness.*`): termos aceitos, um serviço publicado (006) e um profissional
 * com horário (007), atualizados por eventos dos domínios donos, sem ler tabela de outro domínio.
 * KYC (012) e assinatura (019) não bloqueiam: sem KYC, só pagamento no local; sem assinatura, teste.
 */
export type RequirementKey = 'terms_accepted' | 'service_published' | 'professional_with_hours' | 'kyc_approved' | 'subscription_active';
export interface Requirement {
  readonly key: RequirementKey;
  readonly state: 'done' | 'pending' | 'optional';
  readonly blocking: boolean;
}
export interface Readiness {
  readonly can_publish: boolean;
  readonly requirements: Requirement[];
  readonly payment_mode: 'online_and_on_site' | 'on_site_only';
}

const bool = (v: unknown) => v === true || v === 1 || v === '1';

export async function ensureReadiness(tenant: Kysely<TenantSchemaDb>, businessId: string): Promise<void> {
  await tenant.insertInto('tenancy_publication_readiness').values({ business_id: uuidToBin(businessId) }).onDuplicateKeyUpdate({ business_id: uuidToBin(businessId) }).execute();
}

export async function readinessOf(tenant: Kysely<TenantSchemaDb>, businessId: string): Promise<Readiness> {
  await ensureReadiness(tenant, businessId);
  const r = await tenant.selectFrom('tenancy_publication_readiness').selectAll().where('business_id', '=', uuidToBin(businessId)).executeTakeFirstOrThrow();
  const done = (v: unknown, blocking: boolean): Requirement['state'] => (bool(v) ? 'done' : blocking ? 'pending' : 'optional');
  const requirements: Requirement[] = [
    { key: 'terms_accepted', state: done(r.terms_ok, true), blocking: true },
    { key: 'service_published', state: done(r.has_published_service, true), blocking: true },
    { key: 'professional_with_hours', state: done(r.has_professional_with_hours, true), blocking: true },
    { key: 'kyc_approved', state: done(r.kyc_approved, false), blocking: false },
    { key: 'subscription_active', state: r.subscription_state === 'active' ? 'done' : 'optional', blocking: false },
  ];
  return { can_publish: requirements.every((x) => !x.blocking || x.state === 'done'), requirements, payment_mode: bool(r.kyc_approved) ? 'online_and_on_site' : 'on_site_only' };
}

/** Termos: vale para todos os negócios do tenant. */
export async function markTerms(tenant: Kysely<TenantSchemaDb>, ok: boolean): Promise<void> {
  const ids = await tenant.selectFrom('tenancy_business').select('business_id').execute();
  for (const b of ids) {
    await tenant.insertInto('tenancy_publication_readiness').values({ business_id: b.business_id, terms_ok: ok }).onDuplicateKeyUpdate({ terms_ok: ok }).execute();
  }
}

/** Eventos de 006 e 007 (consumidor idempotente: marcar de novo não muda nada). */
export async function markFromEvent(tenant: Kysely<TenantSchemaDb>, eventType: string, businessId: string): Promise<boolean> {
  const col = eventType === 'catalog.service.published.v1' ? 'has_published_service' : eventType === 'workforce.professional.availability_set.v1' ? 'has_professional_with_hours' : undefined;
  if (!col) return false;
  const exists = await tenant.selectFrom('tenancy_business').select('business_id').where('business_id', '=', uuidToBin(businessId)).executeTakeFirst();
  if (!exists) return false;
  await tenant.insertInto('tenancy_publication_readiness').values({ business_id: uuidToBin(businessId), [col]: true }).onDuplicateKeyUpdate({ [col]: true }).execute();
  return true;
}
