import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyDb } from '../db.ts';
import type { TenancyCrypto } from '../crypto.ts';
import type { Spaces } from '../tenant-db.ts';
import { enabledVertical, insertBusiness } from '../business/business.ts';
import { publishEvent } from '../business/context.ts';
import { insertBranch } from '../branches/branches.ts';
import type { AddressInput, Geocoder } from '../branches/address.ts';
import { termsPending } from '../client-profile/terms.ts';
import { requestProvisioning } from '../provisioning/provision.ts';
import { normalizeSlug } from '../slugs/normalize.ts';
import { reserveSlug } from '../slugs/registry.ts';
import { parseAcquisition } from './acquisition.ts';
import { recordOnboardingStep } from '../metrics.ts';
import type { OwnerGranter } from './owner.ts';
import { initialSteps, readProgress, saveProgress, type Step, type StepState } from './progress.ts';

/**
 * Orquestração do onboarding (spec 005, T023/T024; research R3; REQ-NEG-010..014):
 *   1. `startOnboarding` (conta de equipe sem tenant, REQ-IDN-083): gera o `tenant_id`, reserva o slug
 *      no registro global, guarda o pedido (`tenancy_onboarding`, endereço cifrado) e pede o
 *      provisionamento (002, idempotente pela chave da requisição);
 *   2. com o tenant ativo (`tenancy.tenant.provisioned.v1`), `completeOnboarding`: Proprietária (e
 *      Colaboradora no caminho solo) pelo contrato do `identity` (REQ-IDN-084), Cliente, negócio, filial
 *      única sem a palavra "filial" no fluxo, progresso e `tenancy.client.onboarded.v1` (007 cria o
 *      colaborador no caminho solo); idempotente se repetido;
 *   3. a tela consulta o progresso a cada 3 s; passados 2 minutos, segue em segundo plano e o `identity`
 *      avisa por e-mail quando terminar (`notify_owner_by_email`).
 */
export const BACKGROUND_AFTER_MS = 2 * 60_000;

export interface OnboardingDeps {
  readonly spaces: Spaces;
  readonly crypto: TenancyCrypto;
  readonly geocoder: Geocoder;
  readonly grantOwner: OwnerGranter;
  readonly now?: () => Date;
}

export interface StartInput {
  readonly path: 'solo' | 'network';
  readonly businessName: string;
  readonly verticalCode: string;
  readonly slug?: string | undefined;
  readonly soloLocation?: AddressInput | undefined;
  readonly acquisition?: { readonly channel?: string | undefined; readonly ref?: string | undefined } | undefined;
}

export interface OnboardingProgressView {
  readonly tenant_id: string;
  readonly tenant_state: 'provisioning' | 'active' | 'provisioning_failed';
  readonly path: 'solo' | 'network';
  readonly current_step: Step | 'done' | 'business';
  readonly steps: Record<Step, StepState>;
  readonly continues_in_background: boolean;
  readonly business_id: string;
}

const pendingSteps = (path: 'solo' | 'network'): Record<Step, StepState> => ({ ...initialSteps(path), business: 'pending' });

export async function startOnboarding(deps: OnboardingDeps, actor: { readonly accountId: string; readonly correlationId: string }, idempotencyKey: string, input: StartInput): Promise<OnboardingProgressView> {
  const platform = deps.spaces.platform;
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(idempotencyKey)) throw new AppError('platform.validation', 400);
  const existing = await platform.selectFrom('tenancy_onboarding').select('tenant_id').where('account_id', '=', uuidToBin(actor.accountId)).where('idempotency_key', '=', idempotencyKey).executeTakeFirst();
  if (existing) return progressFor(deps, actor.accountId, binToUuid(existing.tenant_id));
  const name = input.businessName.trim();
  if (!name || name.length > 80) throw new AppError('platform.validation', 400);
  const vertical = await enabledVertical(platform, input.verticalCode);
  if (input.path === 'network' && input.soloLocation) throw new AppError('platform.validation', 400);
  const tenantId = newId();
  const businessId = newId();
  const slug = input.slug ?? normalizeSlug(name);
  await reserveSlug(platform, { slug, tenantId, businessId });
  const acq = parseAcquisition(input.acquisition);
  try {
    await platform
      .insertInto('tenancy_onboarding')
      .values({
        tenant_id: uuidToBin(tenantId),
        account_id: uuidToBin(actor.accountId),
        idempotency_key: idempotencyKey,
        path: input.path,
        business_id: uuidToBin(businessId),
        branch_id: input.path === 'solo' ? uuidToBin(newId()) : null,
        business_name: name,
        vertical_code: vertical.vertical_code,
        slug,
        solo_location: input.soloLocation || acq.ref || acq.channel !== 'organic' ? deps.crypto.seal('tenancy_onboarding.solo_location', JSON.stringify({ location: input.soloLocation ?? null, acquisition: acq })) : null,
        state: 'pending',
        last_error: null,
        completed_at: null,
        background_notified_at: null,
      })
      .execute();
  } catch (e) {
    // Mesma chave em paralelo: vence a primeira; a reserva desta tentativa vira órfã e é limpa pelo job.
    if ((e as { code?: string }).code === 'ER_DUP_ENTRY') {
      const won = await platform.selectFrom('tenancy_onboarding').select('tenant_id').where('account_id', '=', uuidToBin(actor.accountId)).where('idempotency_key', '=', idempotencyKey).executeTakeFirstOrThrow();
      return progressFor(deps, actor.accountId, binToUuid(won.tenant_id));
    }
    throw e;
  }
  await requestProvisioning(platform, { tenantId, idempotencyKey: `onboarding:${actor.accountId}:${idempotencyKey}`, synthetic: false, actor: { type: 'service', id: 'onboarding' }, correlationId: actor.correlationId });
  recordOnboardingStep('account', input.path);
  return progressFor(deps, actor.accountId, tenantId);
}

export async function progressFor(deps: Pick<OnboardingDeps, 'spaces' | 'now'>, accountId: string, tenantId?: string): Promise<OnboardingProgressView> {
  const platform = deps.spaces.platform;
  let q = platform.selectFrom('tenancy_onboarding').selectAll().where('account_id', '=', uuidToBin(accountId));
  if (tenantId) q = q.where('tenant_id', '=', uuidToBin(tenantId));
  const o = await q.orderBy('created_at', 'desc').executeTakeFirst();
  if (!o) throw new AppError('platform.not_found', 404);
  const t = await platform.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', o.tenant_id).executeTakeFirst();
  const tenantState = t?.state === 'provisioning_failed' ? 'provisioning_failed' : o.state === 'completed' ? 'active' : 'provisioning';
  const now = (deps.now?.() ?? new Date()).getTime();
  const id = binToUuid(o.tenant_id);
  if (o.state === 'completed') {
    const p = await readProgress(deps.spaces.tenant(id), id);
    if (p) return { tenant_id: id, tenant_state: 'active', path: p.path, current_step: p.current_step, steps: p.steps, continues_in_background: false, business_id: binToUuid(o.business_id) };
  }
  return { tenant_id: id, tenant_state: tenantState, path: o.path, current_step: 'business', steps: pendingSteps(o.path), continues_in_background: tenantState === 'provisioning' && now - new Date(o.created_at).getTime() > BACKGROUND_AFTER_MS, business_id: binToUuid(o.business_id) };
}

/** Consumidor de `tenancy.tenant.provisioned.v1`: termina o onboarding no schema do tenant. */
export async function completeOnboarding(deps: OnboardingDeps, tenantId: string, correlationId: string): Promise<'completed' | 'ignored'> {
  const platform: Kysely<TenancyDb> = deps.spaces.platform;
  const o = await platform.selectFrom('tenancy_onboarding').selectAll().where('tenant_id', '=', uuidToBin(tenantId)).executeTakeFirst();
  if (!o || o.state === 'completed') return 'ignored';
  const now = deps.now?.() ?? new Date();
  const accountId = binToUuid(o.account_id);
  const businessId = binToUuid(o.business_id);
  const vertical = await enabledVertical(platform, o.vertical_code);
  const owner = await deps.grantOwner({ tenantId, accountId, roles: o.path === 'solo' ? ['owner', 'professional'] : ['owner'] });
  const extra = o.solo_location ? (JSON.parse(deps.crypto.open('tenancy_onboarding.solo_location', o.solo_location)) as { location: AddressInput | null; acquisition: ReturnType<typeof parseAcquisition> }) : { location: null, acquisition: parseAcquisition(undefined) };
  const tenant = deps.spaces.tenant(tenantId);
  const termsOk = !(await termsPending(platform, tenant, now));
  const background = now.getTime() - new Date(o.created_at).getTime() > BACKGROUND_AFTER_MS;
  const c = { tenantId, correlationId, accountId };
  await tenant.transaction().execute(async (trx) => {
    const done = await trx.selectFrom('tenancy_business').select('business_id').where('business_id', '=', o.business_id).executeTakeFirst();
    if (done) return;
    await trx.insertInto('tenancy_client_profile').values({ tenant_id: uuidToBin(tenantId), person_type: null, document: null, document_hmac: null, legal_name: null, trade_name: o.business_name, fiscal_address: null, onboarding_path: o.path, acquisition_channel: extra.acquisition.channel, acquisition_ref: extra.acquisition.ref }).execute();
    await insertBusiness(trx, c, { businessId, name: o.business_name, vertical, slug: o.slug, termsOk });
    let branchId: string | null = null;
    if (o.path === 'solo' && o.branch_id) {
      branchId = binToUuid(o.branch_id);
      const base = { businessId, name: o.business_name, branchId, state: 'active' as const };
      try {
        await insertBranch(deps, trx, c, { ...base, ...(extra.location ? { address: extra.location } : {}) });
      } catch (e) {
        // Sem coordenadas, a filial nasce sem endereço; o ponto é marcado no mapa depois (edge case).
        if ((e as { code?: string }).code !== 'tenancy.geocode_manual_required') throw e;
        await insertBranch(deps, trx, c, base);
      }
    }
    await saveProgress(trx, tenantId, o.path, initialSteps(o.path));
    await publishEvent(
      trx,
      'tenancy.client.onboarded.v1',
      { path: o.path, owner_person_id: owner.person_id, owner_account_id: accountId, business_id: businessId, branch_id: branchId, vertical_code: vertical.vertical_code, acquisition_channel: extra.acquisition.channel, acquisition_ref: extra.acquisition.ref, notify_owner_by_email: background },
      c,
    );
  });
  recordOnboardingStep('business', o.path);
  await platform.updateTable('tenancy_onboarding').set({ state: 'completed', completed_at: now, solo_location: null, ...(background ? { background_notified_at: now } : {}) }).where('tenant_id', '=', uuidToBin(tenantId)).execute();
  return 'completed';
}
