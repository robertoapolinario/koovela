import type { Kysely, Updateable } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { BusinessState, ProjectionsDb, TenancyDb, TenantSchemaDb } from '../db.ts';
import { activateSlug, applyProjection, replaceDraftSlug, reserveSlug } from '../slugs/registry.ts';
import { normalizeSlug } from '../slugs/normalize.ts';
import { termsPending } from '../client-profile/terms.ts';
import { audit, forbidden, notFound, publishEvent, type Caller } from './context.ts';
import { effectiveDeposit, validateDeposit } from './health-deposit.ts';
import { ensureReadiness, readinessOf } from './readiness.ts';
import { assertBusinessTransition } from './states.ts';
import { publicUrls, type Purger } from './purge.ts';
import { recordActivation } from '../metrics.ts';

/**
 * Negócio (spec 005; REQ-NEG-001..005, 015, 016, 041, 050, 052, 057, 070, 071): criado em rascunho
 * com a vertical (que define vocabulário e `price_display`), slug reservado antes no registro global,
 * publicação só com a prontidão completa, e o slug fixo depois de publicado (só o Suporte troca).
 */
export interface BusinessDeps {
  readonly platform: Kysely<TenancyDb>;
  readonly projections?: Kysely<ProjectionsDb> | undefined;
  readonly tenant: Kysely<TenantSchemaDb>;
  readonly dropSlugCache?: ((keys: string[]) => Promise<unknown>) | undefined;
  readonly purge?: Purger | undefined;
  readonly now?: () => Date;
}

export interface VerticalRow {
  readonly vertical_code: string;
  readonly category: string;
  readonly customer_label: string;
  readonly price_display: 'public' | 'never';
  readonly health_restrictions: boolean;
  readonly enabled: boolean;
}

export async function verticalOf(platform: Kysely<TenancyDb>, code: string): Promise<VerticalRow | undefined> {
  const v = await platform.selectFrom('tenancy_vertical').selectAll().where('vertical_code', '=', code).executeTakeFirst();
  if (!v) return undefined;
  const vocab = (typeof v.vocabulary === 'string' ? JSON.parse(v.vocabulary) : v.vocabulary) as { customer_label: string };
  return { vertical_code: v.vertical_code, category: v.category, customer_label: vocab.customer_label, price_display: v.price_display, health_restrictions: Boolean(Number(v.health_restrictions)), enabled: Boolean(Number(v.enabled)) };
}

export async function enabledVertical(platform: Kysely<TenancyDb>, code: string): Promise<VerticalRow> {
  const v = await verticalOf(platform, code);
  if (!v?.enabled) throw new AppError('tenancy.vertical_unavailable', 422);
  return v;
}

export interface BusinessView {
  readonly business_id: string;
  readonly name: string;
  readonly vertical_code: string;
  readonly slug: string;
  readonly description: string | null;
  readonly state: BusinessState;
  readonly price_display: 'public' | 'never';
  readonly health_deposit_cents: string | null;
  readonly published_at: string | null;
}

const view = (b: TenantSchemaDb['tenancy_business'] & { business_id: Buffer }): BusinessView => ({
  business_id: binToUuid(b.business_id),
  name: b.name,
  vertical_code: b.vertical_code,
  slug: b.slug,
  description: b.description,
  state: b.state,
  price_display: b.price_display,
  health_deposit_cents: b.health_deposit_cents === null ? null : String(b.health_deposit_cents),
  published_at: b.published_at ? new Date(b.published_at).toISOString() : null,
});

export async function listBusinesses(tenant: Kysely<TenantSchemaDb>): Promise<BusinessView[]> {
  const rows = await tenant.selectFrom('tenancy_business').selectAll().orderBy('created_at').execute();
  return rows.map((r) => view(r as never));
}

export async function loadBusiness(tenant: Kysely<TenantSchemaDb>, businessId: string) {
  const b = await tenant.selectFrom('tenancy_business').selectAll().where('business_id', '=', uuidToBin(businessId)).executeTakeFirst();
  if (!b) throw notFound();
  return b;
}

/**
 * Cria o negócio no schema do tenant (slug já reservado no registro global, research R2). Usada pelo
 * onboarding e por "criar negócio" (segundo negócio do mesmo Cliente, US2 cenário 5).
 */
export async function insertBusiness(
  trx: Kysely<TenantSchemaDb>,
  c: Pick<Caller, 'tenantId' | 'correlationId'> & { readonly accountId?: string },
  input: { readonly businessId: string; readonly name: string; readonly vertical: VerticalRow; readonly slug: string; readonly termsOk: boolean },
): Promise<void> {
  await trx
    .insertInto('tenancy_business')
    .values({
      business_id: uuidToBin(input.businessId),
      name: input.name,
      vertical_code: input.vertical.vertical_code,
      slug: input.slug,
      description: null,
      logo_media_id: null,
      cover_media_id: null,
      media: null,
      geo_lat: null,
      geo_lng: null,
      price_display: input.vertical.price_display,
      health_deposit_cents: null,
      health_deposit_currency: null,
      state: 'draft',
      published_at: null,
    })
    .execute();
  await trx.insertInto('tenancy_publication_readiness').values({ business_id: uuidToBin(input.businessId), terms_ok: input.termsOk }).execute();
  await publishEvent(trx, 'tenancy.business.updated.v1', { business_id: input.businessId, slug: input.slug, vertical_code: input.vertical.vertical_code, price_display: input.vertical.price_display, state: 'draft' }, c);
}

export async function createBusiness(deps: BusinessDeps, c: Caller, input: { readonly name: string; readonly verticalCode: string; readonly slug?: string | undefined }): Promise<BusinessView> {
  const name = input.name.trim();
  if (!name || name.length > 80) throw new AppError('platform.validation', 400);
  const vertical = await enabledVertical(deps.platform, input.verticalCode);
  const slug = input.slug ?? normalizeSlug(name);
  const businessId = newId();
  await reserveSlug(deps.platform, { slug, tenantId: c.tenantId, businessId });
  const termsOk = !(await termsPending(deps.platform, deps.tenant));
  await deps.tenant.transaction().execute((trx) => insertBusiness(trx, c, { businessId, name, vertical, slug, termsOk }));
  return view((await loadBusiness(deps.tenant, businessId)) as never);
}

export async function updateBusiness(
  deps: BusinessDeps,
  c: Caller,
  businessId: string,
  patch: { readonly name?: string | undefined; readonly description?: string | null | undefined; readonly slug?: string | undefined; readonly verticalCode?: string | undefined; readonly healthDepositCents?: bigint | null | undefined },
): Promise<BusinessView> {
  const b = await loadBusiness(deps.tenant, businessId);
  const set: Updateable<TenantSchemaDb['tenancy_business']> = { updated_at: new Date() };
  if (patch.name !== undefined) {
    const n = patch.name.trim();
    if (!n || n.length > 80) throw new AppError('platform.validation', 400);
    set.name = n;
  }
  if (patch.description !== undefined) {
    if (patch.description && patch.description.length > 1000) throw new AppError('platform.validation', 400);
    set.description = patch.description;
  }
  let vertical = await verticalOf(deps.platform, b.vertical_code);
  if (patch.verticalCode !== undefined && patch.verticalCode !== b.vertical_code) {
    // A categoria é do negócio e só muda em rascunho (REQ-NEG-005).
    if (b.state !== 'draft') throw new AppError('tenancy.vertical_locked', 409);
    vertical = await enabledVertical(deps.platform, patch.verticalCode);
    set.vertical_code = vertical.vertical_code;
    set.price_display = vertical.price_display;
  }
  if (patch.healthDepositCents !== undefined) {
    // Sinal do consumidor em saúde é decisão financeira do negócio: vedado em sessão de suporte (CONST V).
    if (c.supportSessionId != null || !c.roles.includes('owner')) throw forbidden();
    set.health_deposit_cents = await validateDeposit(deps.platform, Boolean(vertical?.health_restrictions), patch.healthDepositCents);
    set.health_deposit_currency = set.health_deposit_cents === null ? null : 'BRL';
  }
  if (patch.slug !== undefined && patch.slug !== b.slug) {
    // Depois de publicado, só o Suporte troca o slug (REQ-NEG-041).
    if (b.state !== 'draft') throw new AppError('tenancy.slug_locked', 409);
    await replaceDraftSlug(deps.platform, { oldSlug: b.slug, newSlug: patch.slug, tenantId: c.tenantId, businessId });
    set.slug = patch.slug;
  }
  await deps.tenant.transaction().execute(async (trx) => {
    await trx.updateTable('tenancy_business').set(set).where('business_id', '=', uuidToBin(businessId)).execute();
    const after = await trx.selectFrom('tenancy_business').selectAll().where('business_id', '=', uuidToBin(businessId)).executeTakeFirstOrThrow();
    await publishEvent(trx, 'tenancy.business.updated.v1', { business_id: businessId, slug: after.slug, vertical_code: after.vertical_code, price_display: after.price_display, state: after.state }, c);
  });
  if (b.state === 'published') await deps.purge?.(publicUrls(b.slug));
  return view((await loadBusiness(deps.tenant, businessId)) as never);
}

export async function publishBusiness(deps: BusinessDeps, c: Caller, businessId: string): Promise<BusinessView> {
  const b = await loadBusiness(deps.tenant, businessId);
  if (b.state === 'published') return view(b as never);
  assertBusinessTransition(b.state, 'published');
  const r = await readinessOf(deps.tenant, businessId);
  if (!r.can_publish) throw new AppError('tenancy.publication_not_ready', 409);
  await activateSlug(deps.platform, { slug: b.slug, businessId });
  const now = deps.now?.() ?? new Date();
  await deps.tenant.transaction().execute(async (trx) => {
    await trx.updateTable('tenancy_business').set({ state: 'published', published_at: b.published_at ?? now, updated_at: now }).where('business_id', '=', uuidToBin(businessId)).execute();
    await audit(trx, c, { action: 'business.publish', target: { type: 'business', id: businessId } });
    await publishEvent(trx, 'tenancy.business.published.v1', { business_id: businessId, slug: b.slug, vertical_code: b.vertical_code, price_display: b.price_display, state: 'published' }, c);
  });
  if (deps.projections) {
    await applyProjection(
      { projections: deps.projections },
      [{ slug: b.slug, tenantId: c.tenantId, businessId, state: 'active', redirectTo: null }],
      deps.dropSlugCache,
    );
  }
  if (!b.published_at) {
    const profile = await deps.tenant.selectFrom('tenancy_client_profile').select('onboarding_path').executeTakeFirst();
    recordActivation(profile?.onboarding_path ?? 'network', Math.max(0, (now.getTime() - new Date(b.created_at as unknown as Date).getTime()) / 1000));
  }
  await deps.purge?.(publicUrls(b.slug));
  return view((await loadBusiness(deps.tenant, businessId)) as never);
}

export async function unpublishBusiness(deps: BusinessDeps, c: Caller, businessId: string, reason: 'owner' | 'last_branch_closed' = 'owner', trxIn?: Kysely<TenantSchemaDb>): Promise<void> {
  const run = async (trx: Kysely<TenantSchemaDb>) => {
    const b = await trx.selectFrom('tenancy_business').selectAll().where('business_id', '=', uuidToBin(businessId)).executeTakeFirst();
    if (!b) throw notFound();
    if (b.state !== 'published') return b.slug;
    await trx.updateTable('tenancy_business').set({ state: 'unpublished', updated_at: new Date() }).where('business_id', '=', uuidToBin(businessId)).execute();
    await audit(trx, c, { action: 'business.unpublish', target: { type: 'business', id: businessId }, details: { reason } });
    await publishEvent(trx, 'tenancy.business.unpublished.v1', { business_id: businessId, slug: b.slug, vertical_code: b.vertical_code, price_display: b.price_display, state: 'unpublished' }, c);
    return b.slug;
  };
  const slug = trxIn ? await run(trxIn) : await deps.tenant.transaction().execute(run);
  await deps.purge?.(publicUrls(slug));
}

export { effectiveDeposit, ensureReadiness, readinessOf };
