import { apiBaseFromHost, configureSdk } from '@koovela/sdk';
import { getPublicBusiness } from '@koovela/sdk/business';
import { getPublicCatalog, getPublicCatalogItem, type PublicCatalog, type PublicCatalogItemDetail } from '@koovela/sdk/catalog';
import { getPublicRatings, listPublicReviews, type PageRatings, type PublicReviewPage } from '@koovela/sdk/reviews';
import { listPublicProfessionals, type PublicProfessional } from '@koovela/sdk/workforce';

/**
 * Página pública no servidor (spec 005, T051; research R5): o SSR busca `GET /v1/public/{slug}` no
 * gateway, que resolve o tenant pelo slug. Dentro da rede dos hosts usa `KOOVELA_API_INTERNAL_URL`;
 * sem ela, a API pública do ambiente. O 301 do slug antigo e da filial encerrada não é seguido: vira
 * o 301 da própria página.
 */
export type PublicPage =
  | { readonly kind: 'page'; readonly body: PublicBusiness }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'redirect'; readonly to: string };

export interface PublicBranch {
  readonly branch_id: string;
  readonly name: string;
  readonly slug: string | null;
  readonly address_display: string | null;
  readonly public_geo_point: { lat: number; lng: number } | null;
  readonly timezone: string;
  readonly opening_hours_summary: string[];
  readonly contact_phone?: string | null;
}
export interface PublicBusiness {
  readonly status: 'published';
  readonly business_id: string;
  readonly name: string;
  readonly vertical: { code: string; category: string; customer_label: string };
  readonly description: string;
  readonly logo_url: string | null;
  readonly cover_url: string | null;
  readonly price_display: 'public' | 'never';
  readonly health_deposit: { amount_cents: bigint | string; currency: 'BRL' } | null;
  readonly payment_mode: 'online_and_on_site' | 'on_site_only';
  readonly branches: PublicBranch[];
  readonly og: { title: string; image: string | null; city: string | null };
}

export async function loadPublicPage(request: Request, slug: string, branch?: string): Promise<PublicPage> {
  const url = new URL(request.url);
  configureSdk({ baseUrl: process.env.KOOVELA_API_INTERNAL_URL ?? apiBaseFromHost(url.hostname, url.protocol) });
  const r = await getPublicBusiness(slug, branch ? { branch } : undefined, { redirect: 'manual' }).catch(() => undefined);
  if (!r) return { kind: 'unavailable' };
  if (r.status === 301) {
    // `/v1/public/{novo}?branch=…` → `/{novo}[/{filial}]`, preservando a origem.
    const loc = new URL((r as unknown as { headers: Headers }).headers.get('location') ?? '/', 'http://x');
    const next = loc.pathname.replace(/^\/v1\/public\//, '');
    const b = loc.searchParams.get('branch');
    return { kind: 'redirect', to: `/${next}${b ? `/${b}` : ''}${url.search}` };
  }
  if (r.status === 404) return { kind: 'not_found' };
  if (r.status !== 200) return { kind: 'unavailable' };
  const body = r.data as unknown as PublicBusiness | { status: 'unavailable' };
  return body.status === 'published' ? { kind: 'page', body } : { kind: 'unavailable' };
}

export async function loadPublicCatalog(request: Request, slug: string, branchId?: string): Promise<PublicCatalog | null> {
  const url = new URL(request.url);
  configureSdk({ baseUrl: process.env.KOOVELA_API_INTERNAL_URL ?? apiBaseFromHost(url.hostname, url.protocol) });
  const r = await getPublicCatalog(slug, branchId ? { branch_id: branchId } : undefined).catch(() => undefined);
  return r?.status === 200 ? r.data : null;
}

export async function loadPublicCatalogItem(
  request: Request,
  slug: string,
  itemKind: 'service' | 'combo' | 'package',
  itemId: string,
  branchId?: string,
): Promise<PublicCatalogItemDetail | null> {
  const url = new URL(request.url);
  configureSdk({ baseUrl: process.env.KOOVELA_API_INTERNAL_URL ?? apiBaseFromHost(url.hostname, url.protocol) });
  const r = await getPublicCatalogItem(slug, itemKind, itemId, branchId ? { branch_id: branchId } : undefined).catch(() => undefined);
  return r?.status === 200 ? r.data : null;
}

export async function loadPublicProfessionals(
  request: Request,
  slug: string,
  branchId?: string,
  serviceId?: string,
): Promise<PublicProfessional[]> {
  const url = new URL(request.url);
  configureSdk({ baseUrl: process.env.KOOVELA_API_INTERNAL_URL ?? apiBaseFromHost(url.hostname, url.protocol) });
  const r = await listPublicProfessionals(slug, {
    ...(branchId ? { branch_id: branchId } : {}),
    ...(serviceId ? { service_id: serviceId } : {}),
  }).catch(() => undefined);
  return r?.status === 200 ? r.data.items : [];
}

/** Notas da página (spec 016); `null` quando o estabelecimento não mostra avaliações ou a consulta falha. */
export async function loadPublicRatings(request: Request, slug: string): Promise<PageRatings | null> {
  const url = new URL(request.url);
  configureSdk({ baseUrl: process.env.KOOVELA_API_INTERNAL_URL ?? apiBaseFromHost(url.hostname, url.protocol) });
  const r = await getPublicRatings(slug).catch(() => undefined);
  return r?.status === 200 && r.data.visible ? r.data : null;
}

export async function loadPublicReviews(request: Request, slug: string, branchId?: string): Promise<PublicReviewPage | null> {
  const url = new URL(request.url);
  configureSdk({ baseUrl: process.env.KOOVELA_API_INTERNAL_URL ?? apiBaseFromHost(url.hostname, url.protocol) });
  const r = await listPublicReviews(slug, branchId ? { branch_id: branchId } : undefined).catch(() => undefined);
  return r?.status === 200 ? r.data : null;
}
