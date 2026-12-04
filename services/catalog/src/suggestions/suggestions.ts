import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { requireBusinessRef, type TenancyFallback } from '../business-ref.ts';
import { auditAction, forbidden, isOwner, notFound, publishEvent, type Caller } from '../context.ts';
import type { CatalogGlobalDb, CatalogTenantDb } from '../db.ts';

/**
 * Sugestões por categoria da DF 4.1 (T015; REQ-CAT-004, R10) e importação entre negócios do mesmo Cliente.
 */
export async function listSuggestionsForBusiness(
  deps: { readonly platform: Kysely<CatalogGlobalDb>; readonly tenant: Kysely<CatalogTenantDb>; readonly fallback?: TenancyFallback | undefined },
  c: Caller,
  businessId?: string,
) {
  const b = await requireBusinessRef(deps.tenant, c.tenantId, businessId, deps.fallback);
  const rows = await deps.platform
    .selectFrom('catalog_service_suggestion')
    .selectAll()
    .where('vertical_code', '=', b.vertical_code)
    .where('enabled', '=', true)
    .orderBy('position')
    .orderBy('name')
    .execute();
  return {
    items: rows.map((r) => ({
      suggestion_id: binToUuid(r.suggestion_id),
      vertical_code: r.vertical_code,
      name: r.name,
      short_description: r.short_description,
      typical_duration_min: Number(r.typical_duration_min),
      position: Number(r.position),
      enabled: Boolean(r.enabled),
    })),
  };
}

export async function adminListSuggestions(
  platform: Kysely<CatalogGlobalDb>,
  opts: { readonly verticalCode?: string | undefined; readonly cursor?: string | undefined; readonly limit?: number | undefined } = {},
) {
  let q = platform.selectFrom('catalog_service_suggestion').selectAll();
  if (opts.verticalCode) q = q.where('vertical_code', '=', opts.verticalCode);
  const rows = await q.orderBy('vertical_code').orderBy('position').orderBy('suggestion_id').execute();
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
  const mapped = rows.map((r) => ({
    suggestion_id: binToUuid(r.suggestion_id),
    vertical_code: r.vertical_code,
    name: r.name,
    short_description: r.short_description,
    typical_duration_min: Number(r.typical_duration_min),
    position: Number(r.position),
    enabled: Boolean(r.enabled),
  }));
  const start = opts.cursor ? Math.max(0, mapped.findIndex((x) => x.suggestion_id === opts.cursor) + 1) : 0;
  const page = mapped.slice(start, start + limit);
  return { items: page, next_cursor: start + limit < mapped.length ? page.at(-1)?.suggestion_id ?? null : null };
}

export async function adminCreateSuggestion(
  platform: Kysely<CatalogGlobalDb>,
  c: Caller,
  input: { readonly vertical_code: string; readonly name: string; readonly short_description: string; readonly typical_duration_min: number; readonly position?: number | undefined; readonly enabled?: boolean | undefined },
) {
  if (input.typical_duration_min < 5 || input.typical_duration_min > 720 || input.typical_duration_min % 5 !== 0) {
    throw new AppError('catalog.invalid_duration', 422);
  }
  const id = newId();
  const now = new Date();
  await platform.transaction().execute(async (trx) => {
    await trx
      .insertInto('catalog_service_suggestion')
      .values({
        suggestion_id: uuidToBin(id),
        vertical_code: input.vertical_code.trim(),
        name: input.name.trim(),
        short_description: input.short_description.trim(),
        typical_duration_min: input.typical_duration_min,
        position: input.position ?? 0,
        enabled: input.enabled ?? true,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await auditAction(trx, c, {
      action: 'admin.catalog.suggestions.manage',
      target: { type: 'catalog_service_suggestion', id },
      tenantId: null,
      details: { op: 'create', vertical_code: input.vertical_code },
    });
  });
  return {
    suggestion_id: id,
    vertical_code: input.vertical_code.trim(),
    name: input.name.trim(),
    short_description: input.short_description.trim(),
    typical_duration_min: input.typical_duration_min,
    position: input.position ?? 0,
    enabled: input.enabled ?? true,
  };
}

export async function adminUpdateSuggestion(
  platform: Kysely<CatalogGlobalDb>,
  c: Caller,
  suggestionId: string,
  patch: { readonly name?: string | undefined; readonly short_description?: string | undefined; readonly typical_duration_min?: number | undefined; readonly position?: number | undefined; readonly enabled?: boolean | undefined },
) {
  const row = await platform.selectFrom('catalog_service_suggestion').selectAll().where('suggestion_id', '=', uuidToBin(suggestionId)).executeTakeFirst();
  if (!row) throw notFound();
  const dur = patch.typical_duration_min ?? Number(row.typical_duration_min);
  if (dur < 5 || dur > 720 || dur % 5 !== 0) throw new AppError('catalog.invalid_duration', 422);
  const name = patch.name !== undefined ? patch.name.trim() : row.name;
  const shortDesc = patch.short_description !== undefined ? patch.short_description.trim() : row.short_description;
  const pos = patch.position ?? Number(row.position);
  const enabled = patch.enabled ?? Boolean(row.enabled);

  await platform.transaction().execute(async (trx) => {
    await trx
      .updateTable('catalog_service_suggestion')
      .set({ name, short_description: shortDesc, typical_duration_min: dur, position: pos, enabled, updated_at: new Date() })
      .where('suggestion_id', '=', row.suggestion_id)
      .execute();
    await auditAction(trx, c, {
      action: 'admin.catalog.suggestions.manage',
      target: { type: 'catalog_service_suggestion', id: suggestionId },
      tenantId: null,
      details: { op: 'update', enabled },
    });
  });
  return { suggestion_id: suggestionId, vertical_code: row.vertical_code, name, short_description: shortDesc, typical_duration_min: dur, position: pos, enabled };
}

export async function adminDeleteSuggestion(platform: Kysely<CatalogGlobalDb>, c: Caller, suggestionId: string): Promise<void> {
  const row = await platform.selectFrom('catalog_service_suggestion').selectAll().where('suggestion_id', '=', uuidToBin(suggestionId)).executeTakeFirst();
  if (!row) throw notFound();
  await platform.transaction().execute(async (trx) => {
    await trx.deleteFrom('catalog_service_suggestion').where('suggestion_id', '=', row.suggestion_id).execute();
    await auditAction(trx, c, {
      action: 'admin.catalog.suggestions.manage',
      target: { type: 'catalog_service_suggestion', id: suggestionId },
      tenantId: null,
      details: { op: 'delete' },
    });
  });
}

/** Importa grupos e serviços ativos de outro negócio do mesmo tenant como cópias independentes (edge case R10). */
export async function importCatalogFromBusiness(
  deps: { readonly tenant: Kysely<CatalogTenantDb>; readonly fallback?: TenancyFallback | undefined },
  c: Caller,
  input: { readonly source_business_id: string; readonly target_business_id: string },
) {
  if (!isOwner(c)) throw forbidden();
  await requireBusinessRef(deps.tenant, c.tenantId, input.source_business_id, deps.fallback);
  const target = await requireBusinessRef(deps.tenant, c.tenantId, input.target_business_id, deps.fallback);
  if (input.source_business_id === input.target_business_id) return { groups_copied: 0, services_copied: 0 };

  const now = new Date();
  let groupsCopied = 0;
  let servicesCopied = 0;

  await deps.tenant.transaction().execute(async (trx) => {
    const groups = await trx
      .selectFrom('catalog_service_group')
      .selectAll()
      .where('business_id', '=', uuidToBin(input.source_business_id))
      .orderBy('position')
      .execute();

    const groupMap = new Map<string, string>();
    for (const g of groups) {
      const gid = newId();
      groupMap.set(binToUuid(g.group_id), gid);
      await trx
        .insertInto('catalog_service_group')
        .values({ group_id: uuidToBin(gid), business_id: uuidToBin(target.business_id), name: g.name, position: Number(g.position), created_at: now, updated_at: now })
        .execute();
      groupsCopied += 1;
    }

    const services = await trx
      .selectFrom('catalog_service')
      .selectAll()
      .where('business_id', '=', uuidToBin(input.source_business_id))
      .where('state', '!=', 'archived')
      .orderBy('position')
      .execute();

    let anyPublic = false;
    let firstServiceId: string | undefined;
    for (const s of services) {
      const ver = await trx
        .selectFrom('catalog_service_version')
        .selectAll()
        .where('service_id', '=', s.service_id)
        .where('status', '=', 'current')
        .executeTakeFirst();
      if (!ver) continue;
      const sid = newId();
      const vid = newId();
      const newGroupId = s.group_id ? groupMap.get(binToUuid(s.group_id)) ?? null : null;
      await trx
        .insertInto('catalog_service')
        .values({
          service_id: uuidToBin(sid),
          business_id: uuidToBin(target.business_id),
          group_id: newGroupId ? uuidToBin(newGroupId) : null,
          position: Number(s.position),
          name: s.name,
          description: s.description,
          visibility: s.visibility,
          all_branches: Boolean(s.all_branches),
          state: s.state,
          photo_media_ids: JSON.stringify([]),
          photo_media_urls: JSON.stringify([]),
          service_location_mode: s.service_location_mode,
          quote_mode: s.quote_mode,
          duration_rule: s.duration_rule === null ? null : JSON.stringify(s.duration_rule),
          accepted_subject: s.accepted_subject,
          used: false,
          created_at: now,
          updated_at: now,
        })
        .execute();
      await trx
        .insertInto('catalog_service_version')
        .values({
          service_version_id: uuidToBin(vid),
          service_id: uuidToBin(sid),
          number: 1,
          duration_min: Number(ver.duration_min),
          prep_min: Number(ver.prep_min),
          cleanup_min: Number(ver.cleanup_min),
          price_kind: ver.price_kind,
          amount_cents: ver.amount_cents,
          currency: ver.currency,
          valid_from: now,
          status: 'current',
          author_id: uuidToBin(c.accountId),
          created_at: now,
        })
        .execute();
      if (s.state === 'active' && s.visibility === 'public') {
        anyPublic = true;
        firstServiceId ??= sid;
      }
      servicesCopied += 1;
    }

    if (anyPublic && firstServiceId) {
      await publishEvent(trx, 'catalog.service.published.v1', { item_kind: 'service', item_id: firstServiceId, business_id: target.business_id, state: 'active' }, c);
    }
    await auditAction(trx, c, {
      action: 'catalog.import',
      target: { type: 'tenancy_business', id: target.business_id },
      details: { source_business_id: input.source_business_id, groups_copied: groupsCopied, services_copied: servicesCopied },
    });
  });

  return { groups_copied: groupsCopied, services_copied: servicesCopied };
}
