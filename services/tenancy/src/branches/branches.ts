import type { Kysely, Updateable } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { BranchState, TenancyDb, TenantSchemaDb } from '../db.ts';
import type { TenancyCrypto } from '../crypto.ts';
import { audit, forbidden, isOwner, notFound, publishEvent, reachesBranch, type Caller } from '../business/context.ts';
import { loadBusiness, unpublishBusiness, verticalOf } from '../business/business.ts';
import { assertBranchTransition } from '../business/states.ts';
import type { Purger } from '../business/purge.ts';
import { normalizeSlug, formatValid } from '../slugs/normalize.ts';
import { suggestHolidays, validTimezone } from '../hours/hours.ts';
import { accessibilityOf, parseAccessibility, type Accessibility } from './accessibility.ts';
import { locateAddress, type AddressInput, type Geocoder } from './address.ts';
import { recordCloneActivation } from '../metrics.ts';

/**
 * Filiais (spec 005, T031/T032; REQ-NEG-020..023, 043, 051, 070): endereço e telefone cifrados,
 * coordenadas com envio mínimo, ponto público no centróide quando o endereço fica oculto, slug de
 * filial único no negócio, fuso IANA (padrão `America/Sao_Paulo`), estados com encerramento seguro.
 * O Gerente vê e edita só as filiais do escopo (contato), e outra filial responde 404.
 */
export interface BranchDeps {
  readonly platform: Kysely<TenancyDb>;
  readonly tenant: Kysely<TenantSchemaDb>;
  readonly crypto: TenancyCrypto;
  readonly geocoder: Geocoder;
  readonly purge?: Purger | undefined;
  /** Agendamentos futuros da filial (porta da 009; até ela existir, nenhum). */
  readonly futureAppointments?: (tenantId: string, branchId: string) => Promise<number>;
  readonly now?: () => Date;
}

export const DEFAULT_TIMEZONE = 'America/Sao_Paulo';

export interface BranchInput {
  readonly businessId?: string | undefined;
  readonly name?: string | undefined;
  readonly address?: AddressInput | undefined;
  readonly contactPhone?: string | null | undefined;
  readonly showPhone?: boolean | undefined;
  readonly timezone?: string | undefined;
  readonly slug?: string | null | undefined;
  readonly accessibility?: unknown;
}

export interface BranchView {
  readonly branch_id: string;
  readonly business_id: string;
  readonly name: string;
  readonly state: BranchState;
  readonly timezone: string;
  readonly slug: string | null;
  readonly address_visibility: 'full' | 'neighborhood';
  readonly address_display: string | null;
  readonly contact_phone: string | null;
  readonly accessibility: Accessibility[];
  readonly cloned_from_branch_id: string | null;
}

const phoneOk = (p: string) => /^\+?[0-9]{10,14}$/.test(p.replace(/[\s()-]/g, ''));

export function addressDisplay(crypto: TenancyCrypto, b: Pick<TenantSchemaDb['tenancy_branch'], 'address' | 'neighborhood' | 'city' | 'state_code'>, full: boolean): string | null {
  const tail = [b.neighborhood, b.city && b.state_code ? `${b.city}/${b.state_code}` : b.city].filter(Boolean).join(', ');
  if (!full || !b.address) return tail || null;
  const a = JSON.parse(crypto.open('tenancy_branch.address', b.address)) as { street?: string; number?: string; complement?: string };
  return [[a.street, a.number].filter(Boolean).join(', '), a.complement, tail].filter(Boolean).join(' · ');
}

function toView(crypto: TenancyCrypto, b: TenantSchemaDb['tenancy_branch'] & { branch_id: Buffer }, c: Caller): BranchView {
  const sees = isOwner(c) || c.roles.includes('manager');
  return {
    branch_id: binToUuid(b.branch_id),
    business_id: binToUuid(b.business_id),
    name: b.name,
    state: b.state,
    timezone: String(b.timezone),
    slug: b.slug,
    address_visibility: ((b.address_visibility as unknown) ?? 'full') as 'full' | 'neighborhood',
    address_display: addressDisplay(crypto, b, sees),
    contact_phone: sees && b.contact_phone ? crypto.open('tenancy_branch.contact_phone', b.contact_phone) : null,
    accessibility: accessibilityOf(b.accessibility),
    cloned_from_branch_id: b.cloned_from_branch_id ? binToUuid(b.cloned_from_branch_id) : null,
  };
}

async function loadBranch(tenant: Kysely<TenantSchemaDb>, c: Caller, branchId: string) {
  if (!reachesBranch(c, branchId)) throw notFound();
  const b = await tenant.selectFrom('tenancy_branch').selectAll().where('branch_id', '=', uuidToBin(branchId)).executeTakeFirst();
  if (!b) throw notFound();
  return b;
}

function branchSlug(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const s = normalizeSlug(raw);
  if (s !== raw || !formatValid(s)) throw new AppError('tenancy.slug_invalid', 422, { vars: { reason: 'invalid_format', suggestions: s } });
  return s;
}

const isDup = (e: unknown) => (e as { code?: string }).code === 'ER_DUP_ENTRY';

export async function listBranches(deps: Pick<BranchDeps, 'tenant' | 'crypto'>, c: Caller, businessId: string): Promise<BranchView[]> {
  await loadBusiness(deps.tenant, businessId);
  const rows = await deps.tenant.selectFrom('tenancy_branch').selectAll().where('business_id', '=', uuidToBin(businessId)).orderBy('created_at').execute();
  return rows.filter((r) => reachesBranch(c, binToUuid(r.branch_id))).map((r) => toView(deps.crypto, r as never, c));
}

export async function getBranch(deps: Pick<BranchDeps, 'tenant' | 'crypto'>, c: Caller, branchId: string): Promise<BranchView> {
  return toView(deps.crypto, (await loadBranch(deps.tenant, c, branchId)) as never, c);
}

/** Cria a filial (rascunho; `active` na filial única do autônomo, criada no onboarding). */
export async function insertBranch(
  deps: Pick<BranchDeps, 'crypto' | 'geocoder' | 'now'>,
  trx: Kysely<TenantSchemaDb>,
  c: Pick<Caller, 'tenantId' | 'correlationId'> & { readonly accountId?: string },
  input: BranchInput & { readonly businessId: string; readonly name: string; readonly branchId?: string; readonly state?: BranchState },
): Promise<string> {
  const id = input.branchId ?? newId();
  const tz = input.timezone ?? DEFAULT_TIMEZONE;
  if (!validTimezone(tz)) throw new AppError('tenancy.timezone_invalid', 422);
  if (input.contactPhone && !phoneOk(input.contactPhone)) throw new AppError('tenancy.phone_invalid', 422);
  const loc = input.address ? await locateAddress(input.address, deps.geocoder, (j) => deps.crypto.seal('tenancy_branch.address', j)) : undefined;
  const accessibility = parseAccessibility(input.accessibility);
  const state = input.state ?? 'draft';
  try {
    await trx
      .insertInto('tenancy_branch')
      .values({
        branch_id: uuidToBin(id),
        business_id: uuidToBin(input.businessId),
        name: input.name.trim().slice(0, 80),
        address: loc?.sealedJson ?? null,
        neighborhood: loc?.neighborhood ?? null,
        city: loc?.city ?? null,
        state_code: loc?.state ?? null,
        geo_lat: loc?.point.lat ?? null,
        geo_lng: loc?.point.lng ?? null,
        public_geo_lat: loc?.publicPoint.lat ?? null,
        public_geo_lng: loc?.publicPoint.lng ?? null,
        address_visibility: loc?.visibility ?? 'full',
        accessibility: JSON.stringify(accessibility),
        contact_phone: input.contactPhone ? deps.crypto.seal('tenancy_branch.contact_phone', input.contactPhone) : null,
        show_phone: input.showPhone ?? false,
        timezone: tz,
        slug: branchSlug(input.slug),
        state,
        cloned_from_branch_id: null,
      })
      .execute();
  } catch (e) {
    if (isDup(e)) throw new AppError('tenancy.branch_slug_taken', 409);
    throw e;
  }
  await suggestHolidays(trx, id, { state: loc?.state ?? null, city: loc?.city ?? null }, deps.now?.() ?? new Date());
  // Geolocalização principal do negócio = a primeira filial com ponto (REQ-NEG-004).
  if (loc) await trx.updateTable('tenancy_business').set({ geo_lat: loc.publicPoint.lat, geo_lng: loc.publicPoint.lng }).where('business_id', '=', uuidToBin(input.businessId)).where('geo_lat', 'is', null).execute();
  await publishEvent(trx, 'tenancy.branch.created.v1', { branch_id: id, business_id: input.businessId, state, timezone: tz, accessibility }, c);
  return id;
}

export async function createBranch(deps: BranchDeps, c: Caller, input: BranchInput): Promise<BranchView> {
  if (!input.businessId || !input.name?.trim()) throw new AppError('platform.validation', 400);
  await loadBusiness(deps.tenant, input.businessId);
  const id = await deps.tenant.transaction().execute((trx) => insertBranch(deps, trx, c, { ...input, businessId: input.businessId as string, name: input.name as string }));
  return getBranch(deps, c, id);
}

export async function updateBranch(deps: BranchDeps, c: Caller, branchId: string, patch: BranchInput): Promise<BranchView> {
  const b = await loadBranch(deps.tenant, c, branchId);
  const owner = isOwner(c);
  // Recepção e Colaborador só leem; Gerente edita só o contato da própria filial (REQ-NEG-070).
  if (!owner && !c.roles.includes('manager')) throw forbidden();
  if (!owner && (patch.name !== undefined || patch.address !== undefined || patch.slug !== undefined || patch.timezone !== undefined || patch.accessibility !== undefined || patch.businessId !== undefined)) throw forbidden();
  if (patch.businessId !== undefined && patch.businessId !== binToUuid(b.business_id)) throw new AppError('tenancy.branch_business_locked', 409);
  const set: Updateable<TenantSchemaDb['tenancy_branch']> = { updated_at: new Date() };
  if (patch.name !== undefined) set.name = patch.name.trim().slice(0, 80);
  if (patch.contactPhone !== undefined) {
    if (patch.contactPhone && !phoneOk(patch.contactPhone)) throw new AppError('tenancy.phone_invalid', 422);
    set.contact_phone = patch.contactPhone ? deps.crypto.seal('tenancy_branch.contact_phone', patch.contactPhone) : null;
  }
  if (patch.showPhone !== undefined) set.show_phone = patch.showPhone;
  if (patch.timezone !== undefined) {
    if (!validTimezone(patch.timezone)) throw new AppError('tenancy.timezone_invalid', 422);
    set.timezone = patch.timezone;
  }
  if (patch.slug !== undefined) set.slug = branchSlug(patch.slug);
  if (patch.accessibility !== undefined) set.accessibility = JSON.stringify(parseAccessibility(patch.accessibility));
  let publicPoint: { lat: number; lng: number } | undefined;
  if (patch.address) {
    const loc = await locateAddress(patch.address, deps.geocoder, (j) => deps.crypto.seal('tenancy_branch.address', j));
    publicPoint = loc.publicPoint;
    Object.assign(set, { address: loc.sealedJson, neighborhood: loc.neighborhood, city: loc.city, state_code: loc.state, geo_lat: loc.point.lat, geo_lng: loc.point.lng, public_geo_lat: loc.publicPoint.lat, public_geo_lng: loc.publicPoint.lng, address_visibility: loc.visibility });
  }
  try {
    await deps.tenant.transaction().execute(async (trx) => {
      await trx.updateTable('tenancy_branch').set(set).where('branch_id', '=', uuidToBin(branchId)).execute();
      if (publicPoint) {
        const primary = await trx.selectFrom('tenancy_branch').select('branch_id').where('business_id', '=', b.business_id).orderBy('created_at').limit(1).executeTakeFirst();
        if (primary && binToUuid(primary.branch_id) === branchId) {
          await trx.updateTable('tenancy_business').set({ geo_lat: publicPoint.lat, geo_lng: publicPoint.lng }).where('business_id', '=', b.business_id).execute();
        }
      }
      const after = await trx.selectFrom('tenancy_branch').select(['state', 'timezone', 'accessibility', 'business_id']).where('branch_id', '=', uuidToBin(branchId)).executeTakeFirstOrThrow();
      await publishEvent(trx, 'tenancy.branch.state_changed.v1', { branch_id: branchId, business_id: binToUuid(after.business_id), state: after.state, timezone: String(after.timezone), accessibility: accessibilityOf(after.accessibility) }, c);
    });
  } catch (e) {
    if (isDup(e)) throw new AppError('tenancy.branch_slug_taken', 409);
    throw e;
  }
  return getBranch(deps, c, branchId);
}

/** Ativar, pausar e encerrar (REQ-NEG-021/023): encerrar exige nenhum agendamento futuro. */
export async function changeBranchState(deps: BranchDeps, c: Caller, branchId: string, to: BranchState): Promise<BranchView> {
  const b = await loadBranch(deps.tenant, c, branchId);
  if (b.state === to) return getBranch(deps, c, branchId);
  assertBranchTransition(b.state, to);
  if (to === 'closed' && (await (deps.futureAppointments ?? (async () => 0))(c.tenantId, branchId)) > 0) throw new AppError('tenancy.branch_has_future_appointments', 409);
  const businessId = binToUuid(b.business_id);
  if (to === 'active') {
    // A categoria é do negócio: só abre filial de negócio com vertical ativa (REQ-NEG-005).
    const biz = await loadBusiness(deps.tenant, businessId);
    if (!(await verticalOf(deps.platform, biz.vertical_code))?.enabled) throw new AppError('tenancy.vertical_unavailable', 422);
  }
  await deps.tenant.transaction().execute(async (trx) => {
    await trx.updateTable('tenancy_branch').set({ state: to, updated_at: new Date() }).where('branch_id', '=', uuidToBin(branchId)).execute();
    await audit(trx, c, { action: 'branch.change_state', target: { type: 'branch', id: branchId }, details: { from: b.state, to } });
    await publishEvent(trx, 'tenancy.branch.state_changed.v1', { branch_id: branchId, business_id: businessId, state: to, timezone: String(b.timezone), accessibility: accessibilityOf(b.accessibility) }, c);
    if (to === 'closed') {
      const others = await trx.selectFrom('tenancy_branch').select('branch_id').where('business_id', '=', b.business_id).where('state', '=', 'active').executeTakeFirst();
      // Encerrar a última filial ativa despublica o negócio (edge case; REQ-NEG-023).
      if (!others) await unpublishBusiness({ ...deps }, c, businessId, 'last_branch_closed', trx);
    }
  });
  if (to === 'active' && b.state === 'draft' && b.cloned_from_branch_id) recordCloneActivation(Math.max(0, (Date.now() - new Date(b.created_at as unknown as Date).getTime()) / 1000));
  const biz = await loadBusiness(deps.tenant, businessId);
  if (to === 'closed' && biz.state === 'published' && b.slug) await deps.purge?.([`https://koovela.com/${biz.slug}/${b.slug}`]);
  return getBranch(deps, c, branchId);
}

/**
 * Clonagem (T032; REQ-NEG-021/022): nova filial em rascunho com horário, exceções futuras e
 * configurações de exibição da original; sem endereço, telefone nem equipe. O catálogo é copiado pela
 * 006 ao consumir `tenancy.branch.cloned.v1`; a comissão da 007 é por negócio e não é copiada.
 */
export async function cloneBranch(deps: BranchDeps, c: Caller, sourceId: string, input: { readonly name?: string | undefined } = {}): Promise<BranchView> {
  const src = await loadBranch(deps.tenant, c, sourceId);
  if (src.state === 'closed') throw new AppError('tenancy.invalid_transition', 409, { vars: { from: 'closed', to: 'clone' } });
  const id = newId();
  const today = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .insertInto('tenancy_branch')
      .values({
        branch_id: uuidToBin(id),
        business_id: src.business_id,
        name: (input.name?.trim() || `${src.name} (nova)`).slice(0, 80),
        address: null,
        neighborhood: null,
        city: null,
        state_code: null,
        geo_lat: null,
        geo_lng: null,
        public_geo_lat: null,
        public_geo_lng: null,
        address_visibility: src.address_visibility,
        accessibility: typeof src.accessibility === 'string' ? src.accessibility : JSON.stringify(src.accessibility ?? []),
        contact_phone: null,
        show_phone: src.show_phone,
        timezone: src.timezone,
        slug: null,
        state: 'draft',
        cloned_from_branch_id: src.branch_id,
      })
      .execute();
    const hours = await trx.selectFrom('tenancy_opening_hours').selectAll().where('branch_id', '=', src.branch_id).execute();
    for (const h of hours) await trx.insertInto('tenancy_opening_hours').values({ ...h, branch_id: uuidToBin(id) }).execute();
    const ex = await trx.selectFrom('tenancy_hours_exception').selectAll().where('branch_id', '=', src.branch_id).where('date', '>=', today).execute();
    for (const e of ex) await trx.insertInto('tenancy_hours_exception').values({ ...e, exception_id: uuidToBin(newId()), branch_id: uuidToBin(id), intervals: typeof e.intervals === 'string' ? e.intervals : JSON.stringify(e.intervals) }).execute();
    await publishEvent(trx, 'tenancy.branch.created.v1', { branch_id: id, business_id: binToUuid(src.business_id), state: 'draft', timezone: String(src.timezone), accessibility: accessibilityOf(src.accessibility) }, c);
    await publishEvent(trx, 'tenancy.branch.cloned.v1', { source_branch_id: sourceId, target_branch_id: id }, c);
  });
  return getBranch(deps, c, id);
}
