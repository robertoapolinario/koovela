import type { Kysely } from 'kysely';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyDb, TenantSchemaDb } from '../db.ts';
import type { TenancyCrypto } from '../crypto.ts';
import { verticalOf } from '../business/business.ts';
import { effectiveDeposit } from '../business/health-deposit.ts';
import { readinessOf } from '../business/readiness.ts';
import { addressDisplay } from '../branches/branches.ts';
import { readHours } from '../hours/hours.ts';

/**
 * Página pública do estabelecimento (spec 005, T047; REQ-NEG-050..055/057): só dados públicos.
 * Saúde: nenhum preço (`price_display = never`, `[D47]`) e, se configurado, o valor do sinal (`[D48]`).
 * Endereço completo ou só o bairro (com o ponto do centróide). Despublicado, tenant suspenso ou filial
 * encerrada: `unavailable`, mensagem neutra, sem o motivo (REQ-NEG-053). Filial encerrada leva à página
 * do negócio (`redirect_to_business`).
 */
export type PublicResult =
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'redirect_to_business'; readonly slug: string }
  | { readonly kind: 'page'; readonly body: Record<string, unknown>; readonly businessId: string; readonly branchId: string | null };

const WEEKDAYS = ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'];
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export function hoursSummary(weekly: { weekday: number; intervals: { start: string; end: string }[] }[]): string[] {
  return weekly.map((d) => `${WEEKDAYS[d.weekday - 1]} ${d.intervals.length ? d.intervals.map((i) => `${i.start}–${i.end}`).join(', ') : 'fechado'}`);
}

export async function publicBusiness(
  deps: { readonly platform: Kysely<TenancyDb>; readonly tenant: Kysely<TenantSchemaDb>; readonly crypto: TenancyCrypto },
  tenantId: string,
  slug: string,
  branchSlug?: string | null,
): Promise<PublicResult> {
  const t = await deps.platform.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', uuidToBin(tenantId)).executeTakeFirst();
  if (!t) return { kind: 'not_found' };
  if (t.state !== 'active' && t.state !== 'migration_pending') return { kind: 'unavailable' };
  const b = await deps.tenant.selectFrom('tenancy_business').selectAll().where('slug', '=', slug).executeTakeFirst();
  if (!b) return { kind: 'not_found' };
  if (b.state !== 'published') return { kind: 'unavailable' };
  let branches = await deps.tenant.selectFrom('tenancy_branch').selectAll().where('business_id', '=', b.business_id).orderBy('created_at').execute();
  let branchId: string | null = null;
  if (branchSlug) {
    const one = branches.find((x) => x.slug === branchSlug);
    if (!one) return { kind: 'not_found' };
    if (one.state === 'closed') return { kind: 'redirect_to_business', slug };
    if (one.state !== 'active') return { kind: 'unavailable' };
    branches = [one];
    branchId = binToUuid(one.branch_id);
  }
  const visible = branches.filter((x) => x.state === 'active');
  const vertical = await verticalOf(deps.platform, b.vertical_code);
  const media = (b.media ? (typeof b.media === 'string' ? JSON.parse(b.media) : b.media) : {}) as { logo?: Record<string, Record<string, string>>; cover?: Record<string, Record<string, string>> };
  const deposit = await effectiveDeposit(deps.platform, b.health_deposit_cents === null ? null : BigInt(b.health_deposit_cents));
  const readiness = await readinessOf(deps.tenant, binToUuid(b.business_id));
  const items = [];
  for (const x of visible) {
    const hours = await readHours(deps.tenant, binToUuid(x.branch_id), String(x.timezone));
    const full = (x.address_visibility as unknown) !== 'neighborhood';
    items.push({
      branch_id: binToUuid(x.branch_id),
      name: x.name,
      slug: x.slug,
      address_display: addressDisplay(deps.crypto, x, full),
      public_geo_point: x.public_geo_lat === null ? null : { lat: num(x.public_geo_lat), lng: num(x.public_geo_lng) },
      timezone: String(x.timezone),
      opening_hours_summary: hoursSummary(hours.weekly),
      contact_phone: Number(x.show_phone) && x.contact_phone ? deps.crypto.open('tenancy_branch.contact_phone', x.contact_phone) : null,
    });
  }
  const cover = media.cover?.webp?.['1280'] ?? null;
  return {
    kind: 'page',
    businessId: binToUuid(b.business_id),
    branchId,
    body: {
      status: 'published',
      business_id: binToUuid(b.business_id),
      name: b.name,
      vertical: { code: b.vertical_code, category: vertical?.category ?? '', customer_label: vertical?.customer_label ?? 'cliente' },
      description: b.description ?? '',
      logo_url: media.logo?.webp?.['320'] ?? null,
      cover_url: cover,
      price_display: b.price_display,
      health_deposit: deposit ? { amount_cents: Number(deposit.amount_cents), currency: deposit.currency } : null,
      payment_mode: readiness.payment_mode,
      branches: items,
      og: { title: b.name, image: cover, city: items[0]?.address_display?.split(', ').at(-1) ?? null },
    },
  };
}
