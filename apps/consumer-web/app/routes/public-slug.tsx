import { useEffect, useRef, useState } from 'react';
import { Link, data, redirect, useLoaderData } from 'react-router';
import { t } from '@koovela/i18n';
import { ApiStatus } from '@koovela/ui-web';
import { apiBaseFromHost, configureSdk } from '@koovela/sdk';
import { recordPageVisit } from '@koovela/sdk/business';
import { listMyBalances } from '@koovela/sdk/payments';
import { isAppHost } from '../host.ts';
import { PublicReviews, RatingHeader, RatingInline } from '../components/PublicReviews.tsx';
import { loadPublicCatalog, loadPublicPage, loadPublicProfessionals, loadPublicRatings, loadPublicReviews, type PublicBusiness } from '../public-api.ts';
import { RESERVED_SLUGS, normalizeSlug } from '../slug.ts';
import type { Route } from './+types/public-slug';
import { loadMapLibrary } from '../map-library.ts';

const REVIEWS_TAB = 'avaliacoes';

/**
 * W04/W07/W09 · Chegada pelo link ou QR, catálogo agrupado por filial e equipe pública (Figma 47:125,
 * 47:362; specs 005/006/007): SSR sem PII nem comissões na vitrine. Com `?aba=avaliacoes`, a aba Avaliações
 * (204:8623; spec 016 US2), só onde o estabelecimento mostra avaliações.
 */
export async function loader({ params, request }: Route.LoaderArgs) {
  if (isAppHost(request)) throw data(null, { status: 404 });
  const slug = normalizeSlug(params.slug ?? '');
  const branch = params.branch ? normalizeSlug(params.branch) : undefined;
  if (slug !== params.slug || (params.branch !== undefined && branch !== params.branch)) {
    throw redirect(`/${slug}${branch ? `/${branch}` : ''}`, 301);
  }
  if (RESERVED_SLUGS.has(slug)) throw data(null, { status: 404 });
  const page = await loadPublicPage(request, slug, branch);
  if (page.kind === 'redirect') throw redirect(page.to, 301);
  if (page.kind === 'not_found') throw data(null, { status: 404 });
  const selectedBranchId = page.kind === 'page'
    ? (branch ? page.body.branches.find((b) => b.slug === branch)?.branch_id : page.body.branches[0]?.branch_id)
    : undefined;
  // As avaliações são de todas as unidades, menos no link de uma filial; os nomes delas saem das mesmas listas.
  const reviewsBranchId = branch ? selectedBranchId : undefined;
  const reviewsTab = new URL(request.url).searchParams.get('aba') === REVIEWS_TAB;
  const listsBranchId = reviewsTab ? reviewsBranchId : selectedBranchId;
  const [catalog, professionals, ratings, firstReviews] = page.kind === 'page'
    ? await Promise.all([
        loadPublicCatalog(request, slug, listsBranchId),
        loadPublicProfessionals(request, slug, listsBranchId),
        loadPublicRatings(request, slug),
        reviewsTab ? loadPublicReviews(request, slug, reviewsBranchId) : null,
      ])
    : [null, [], null, null];
  return data(
    { slug, branch: branch ?? null, page: page.kind === 'page' ? page.body : null, catalog, professionals, ratings, reviews: ratings ? firstReviews : null, reviewsBranchId },
    { headers: { 'cache-control': 'public, s-maxage=60, stale-while-revalidate=300', ...(page.kind === 'unavailable' ? { 'x-robots-tag': 'noindex' } : {}) } },
  );
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

export function meta({ data: d }: Route.MetaArgs) {
  const p = d?.page;
  const url = `https://koovela.com/${d?.slug ?? ''}${d?.branch ? `/${d.branch}` : ''}`;
  if (!p) return [{ title: t('public.unavailable_title') }, { name: 'robots', content: 'noindex' }];
  const description = [p.vertical.category, p.og.city].filter(Boolean).join(' · ');
  return [
    { title: `${p.name} · Koovela` },
    { name: 'description', content: p.description || description },
    { property: 'og:type', content: 'website' },
    { property: 'og:url', content: url },
    { property: 'og:title', content: p.og.title },
    { property: 'og:description', content: description },
    ...(p.og.image ? [{ property: 'og:image', content: p.og.image }] : []),
    { name: 'twitter:card', content: p.og.image ? 'summary_large_image' : 'summary' },
    { tagName: 'link', rel: 'canonical', href: url },
  ];
}

const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]?.toUpperCase()).join('');
const brl = (amountInCents: bigint) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(amountInCents) / 100);

function useVisit(slug: string, branch: string | null) {
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const src = params.get('src') === 'qr' ? 'qr' : params.get('src') === 'link' ? 'link' : 'direct';
    configureSdk({ baseUrl: apiBaseFromHost(window.location.hostname, window.location.protocol), web: true });
    void recordPageVisit(slug, { src, ...(branch ? { branch } : {}) }).catch(() => undefined);
    // Origem de primeira parte até o agendamento (spec 009); só a origem, nada do visitante.
    if (src !== 'direct') document.cookie = `kv_src=${src}; path=/; max-age=86400; SameSite=Lax${window.location.protocol === 'https:' ? '; Secure' : ''}`;
  }, [slug, branch]);
}

type Balance = {
  readonly account_id: string;
  readonly balance: number;
  readonly reserved: number;
  readonly available: number;
  readonly used?: number | undefined;
  readonly package_name?: string | null | undefined;
  readonly expires_at: string | null;
};
const shortDate = (iso: string) => new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));

/**
 * Saldos de sessões do consumidor neste estabelecimento (spec 012 US8, T058/T079; tela W04/W07,
 * na página do estabelecimento por decisão do Roberto de 2026-12-17). Sem sessão ou sem saldo, não
 * aparece nada.
 */
function MyBalances({ slug }: { readonly slug: string }) {
  const [items, setItems] = useState<readonly Balance[]>([]);
  useEffect(() => {
    void listMyBalances(slug)
      .then((r) => (r.status === 200 && Array.isArray(r.data?.items) ? setItems(r.data.items as Balance[]) : undefined))
      .catch(() => undefined);
  }, [slug]);
  if (items.length === 0) return null;
  return (
    <section className="kv-stack" data-testid="my-balances" aria-labelledby="balances-title">
      <h2 id="balances-title">{t('payments.balances_title')}</h2>
      <ul className="kv-plain kv-stack">
        {items.map((b) => (
          <li key={b.account_id} className="kv-cell-text" data-testid="my-balance">
            <strong data-testid="my-balance-name">{b.package_name?.trim() || t('payments.balances_package_default')}</strong>
            <strong data-testid="my-balance-available">{t('payments.balances_available', { available: b.available, balance: b.balance })}</strong>
            <small data-testid="my-balance-reserved">{t('payments.balances_reserved', { count: b.reserved })}</small>
            {typeof b.used === 'number' ? <small data-testid="my-balance-used">{t('payments.balances_used', { count: b.used })}</small> : null}
            <small data-testid="my-balance-expiry">{b.expires_at ? t('payments.balances_expires', { date: shortDate(b.expires_at) }) : t('payments.balances_no_expiry')}</small>
          </li>
        ))}
      </ul>
    </section>
  );
}

function BranchMap({ branches }: { readonly branches: PublicBusiness['branches'] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const points = branches.filter((b) => b.public_geo_point);
    if (!ref.current || points.length === 0) return;
    let map: { remove(): void } | undefined;
    // MapLibre + tiles do OpenFreeMap só no navegador e abaixo da dobra: fora do caminho do LCP.
    void loadMapLibrary().then((ml) => {
      if (!ref.current) return;
      const first = points[0]!.public_geo_point!;
      const m = new ml.Map({ container: ref.current, style: 'https://tiles.openfreemap.org/styles/liberty', center: [first.lng, first.lat], zoom: 14, attributionControl: { compact: true } });
      const markerColor = getComputedStyle(document.documentElement).getPropertyValue('--color-surface-brand').trim();
      for (const b of points) new ml.Marker(markerColor ? { color: markerColor } : undefined).setLngLat([b.public_geo_point!.lng, b.public_geo_point!.lat]).addTo(m);
      map = m;
    });
    return () => map?.remove();
  }, [branches]);
  return <div ref={ref} className="kv-map" role="region" aria-label={t('public.map_label')} />;
}

/** Seções da página (Figma 204:8623). Fora de Avaliações, os serviços, a equipe e as unidades ficam na mesma página. */
function PageTabs({ base, reviews }: { readonly base: string; readonly reviews: boolean }) {
  const tabs = [
    { to: base, key: 'services', active: !reviews },
    { to: `${base}#equipe`, key: 'team', active: false },
    { to: `${base}?aba=${REVIEWS_TAB}`, key: 'reviews', active: reviews },
    { to: `${base}#sobre`, key: 'about', active: false },
  ];
  return (
    <nav className="kv-tabs kv-public-tabs" aria-label={t('review.public_tabs')}>
      {tabs.map(({ to, key, active }) => (
        <Link key={key} to={to} preventScrollReset={!to.includes('#')} aria-current={active ? 'page' : undefined}>
          {t(`review.public_tab_${key}`)}
        </Link>
      ))}
    </nav>
  );
}

export default function PublicSlug() {
  const { slug, branch, page, catalog, professionals, ratings, reviews, reviewsBranchId } = useLoaderData<typeof loader>();
  useVisit(slug, branch);
  if (!page) {
    return (
      <>
        <main id="conteudo" className="kv-main kv-public-unavailable" data-screen-code="W07-unavailable">
          <h1>{t('public.unavailable_title')}</h1>
          <p>{t('public.unavailable')}</p>
        </main>
        <footer className="kv-footer">
          <ApiStatus />
        </footer>
      </>
    );
  }
  const activeBranch = (branch ? page.branches.find((b) => b.slug === branch) : undefined) ?? page.branches[0];
  const first = activeBranch ?? page.branches[0];
  const firstBookable = catalog?.groups.flatMap((g) => g.items).find((it) => it.kind === 'service' || it.kind === 'combo');
  const headerRating = ratings && (reviewsBranchId ? (ratings.branches.find((b) => b.branch_id === reviewsBranchId) ?? { average: null, count_12m: 0 }) : ratings.business);
  const ratingOf = (professionalId: string) => ratings?.professionals.find((r) => r.professional_id === professionalId);
  const hidePrice = page.price_display === 'never' || catalog?.price_display === 'never';
  return (
    <>
      <main id="conteudo" className="kv-public" data-screen-code={branch ? 'W04' : 'W07'}>
        <div className="kv-public-cover">{page.cover_url ? <img src={page.cover_url} alt="" width={1280} height={320} fetchPriority="high" /> : null}</div>
        <div className="kv-public-body">
          <section className="kv-stack">
            <header className="kv-public-head">
              {page.logo_url ? <img className="kv-avatar-lg" src={page.logo_url} alt={t('public.logo_alt', { name: page.name })} width={96} height={96} /> : <span className="kv-avatar-lg" aria-hidden="true">{initials(page.name)}</span>}
              <div>
                <h1>{page.name}</h1>
                <p className="kv-muted">{[page.vertical.category, first?.address_display, first?.opening_hours_summary.find((h) => !h.endsWith('fechado'))].filter(Boolean).join(' · ')}</p>
                {headerRating ? <RatingHeader rating={headerRating} /> : null}
              </div>
            </header>
            {ratings ? <PageTabs base={`/${slug}${branch ? `/${branch}` : ''}`} reviews={reviews !== null} /> : null}
            {reviews ? (
              <PublicReviews
                key={`${slug}/${branch ?? ''}`}
                slug={slug}
                branchId={reviewsBranchId}
                first={reviews}
                itemNames={Object.fromEntries((catalog?.groups ?? []).flatMap((g) => g.items.map((it) => [it.id, it.name])))}
                professionalNames={Object.fromEntries(professionals.map((p) => [p.professional_id, p.display_name]))}
              />
            ) : (
              <>
                {page.description ? <p>{page.description}</p> : null}

                <h2>{t('public.catalog_title')}</h2>
                {catalog && catalog.groups.length > 0 ? (
                  <div className="kv-stack" data-testid="public-catalog">
                    {catalog.groups.map((grp) => (
                      <section key={grp.name} className="kv-stack">
                        <h3>{grp.name}</h3>
                        <ul className="kv-plain kv-stack">
                          {grp.items.map((it) => (
                            <li key={`${it.kind}-${it.id}`} className="kv-panel kv-device" data-testid="public-catalog-item">
                              <Link to={`/${slug}/servico/${it.id}?kind=${it.kind}`} className="kv-cell-text">
                                <strong>{it.name}</strong>
                                <small>
                                  {t('public.duration_min', { min: it.duration_min })}
                                  {it.sessions ? ` · ${t('public.sessions_count', { count: it.sessions })}` : ''}
                                </small>
                              </Link>
                              {!hidePrice && it.price ? (
                                <div className="kv-cell-text">
                                  <strong>
                                    {it.price_kind === 'from'
                                      ? t('public.price_from', { value: brl(BigInt(it.price.amount_cents)) })
                                      : Number(it.price.amount_cents) === 0
                                        ? t('public.price_free')
                                        : brl(BigInt(it.price.amount_cents))}
                                  </strong>
                                  {it.savings ? <small>{t('public.savings', { value: brl(BigInt(it.savings.amount_cents)) })}</small> : null}
                                </div>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      </section>
                    ))}
                  </div>
                ) : (
                  <p className="kv-muted">{t('public.catalog_empty')}</p>
                )}

                <section id="equipe" className="kv-stack" data-testid="screen-W09" aria-labelledby="team-title">
                  <h2 id="team-title">{t('workforce.public_team_title')}</h2>
                  {professionals.length > 0 ? (
                    <ul className="kv-plain kv-stack" data-testid="public-professionals">
                      {professionals.map((pro) => (
                        <li key={pro.professional_id} className="kv-panel kv-stack" data-testid="public-professional-card">
                          <strong>{pro.display_name}</strong>
                          <RatingInline rating={ratingOf(pro.professional_id)} />
                          {pro.council && pro.registration_number ? (
                            <small>{`${pro.council} ${pro.registration_number}${pro.registration_uf ? `-${pro.registration_uf}` : ''}`}</small>
                          ) : null}
                          {pro.specialties.length > 0 ? <small className="kv-muted">{pro.specialties.join(' · ')}</small> : null}
                          {pro.bio ? <p className="kv-muted">{pro.bio}</p> : null}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="kv-muted">{t('workforce.public_no_professionals')}</p>
                  )}
                </section>

                <h2 id="sobre">{page.branches.length > 1 ? t('public.branches') : t('public.where')}</h2>
                <ul className="kv-plain kv-stack">
                  {page.branches.map((b) => (
                    <li key={b.branch_id} className="kv-panel kv-stack" data-testid="public-branch">
                      <strong>{b.name}</strong>
                      {b.address_display ? <span>{b.address_display}</span> : null}
                      <ul className="kv-plain kv-hours-summary" aria-label={t('public.hours_of', { name: b.name })}>
                        {b.opening_hours_summary.map((h) => (
                          <li key={h}>{h}</li>
                        ))}
                      </ul>
                      {b.contact_phone ? <a href={`tel:${b.contact_phone}`}>{b.contact_phone}</a> : null}
                    </li>
                  ))}
                </ul>
                <BranchMap branches={page.branches} />
              </>
            )}
          </section>
          <aside className="kv-panel kv-stack" aria-labelledby="book-title">
            <h2 id="book-title">{t('public.book_title')}</h2>
            {firstBookable && first ? (
              <Link
                to={`/${slug}/agendar?kind=${firstBookable.kind}&item_id=${firstBookable.id}&branch_id=${first.branch_id}`}
                className="kv-button"
                data-testid="public-book-cta"
              >
                {t('appointments.choose_slot_and_book')}
              </Link>
            ) : (
              <p className="kv-muted">{t('public.book_soon')}</p>
            )}
            {hidePrice ? <p data-testid="no-price">{t('public.health_no_price')}</p> : null}
            {page.health_deposit ? <p data-testid="health-deposit">{t('public.health_deposit', { value: brl(BigInt(page.health_deposit.amount_cents)) })}</p> : null}
            <p className="kv-muted">
              {page.payment_mode === 'on_site_only'
                ? page.health_deposit
                  ? t('public.pay_rest_on_site')
                  : t('public.pay_on_site')
                : t('public.pay_online')}
            </p>
            <MyBalances slug={slug} />
          </aside>
        </div>
      </main>
      <footer className="kv-footer">
        <ApiStatus />
      </footer>
    </>
  );
}
