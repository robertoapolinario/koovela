import { Link, data, useLoaderData } from 'react-router';
import { t } from '@koovela/i18n';
import { ApiStatus } from '@koovela/ui-web';
import { isAppHost } from '../host.ts';
import { loadPublicCatalogItem } from '../public-api.ts';
import { normalizeSlug } from '../slug.ts';
import type { Route } from './+types/public-service';

/**
 * W08 · Detalhe do serviço, combo ou pacote na vitrine pública (spec 006, T048; REQ-CAT-051):
 * fotos, descrição, duração, etapas do combo, regras de devolução CDC + pós-CDC do pacote e
 * unidades onde é oferecido; saúde oculta qualquer campo monetário (`price_display === 'never'`).
 */
export async function loader({ params, request }: Route.LoaderArgs) {
  if (isAppHost(request)) throw data(null, { status: 404 });
  const slug = normalizeSlug(params.slug ?? '');
  const id = params.id ?? '';
  const url = new URL(request.url);
  const rawKind = url.searchParams.get('kind');
  const kind: 'service' | 'combo' | 'package' =
    rawKind === 'combo' || rawKind === 'package' ? rawKind : 'service';
  const branchId = url.searchParams.get('branch_id') ?? undefined;
  const item = await loadPublicCatalogItem(request, slug, kind, id, branchId);
  if (!item) throw data(null, { status: 404 });
  return data({ slug, item }, { headers: { 'cache-control': 'public, s-maxage=60, stale-while-revalidate=300' } });
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

export function meta({ data: d }: Route.MetaArgs) {
  if (!d?.item) return [{ title: `${t('public.unavailable_title')} · Koovela` }];
  return [{ title: `${d.item.name} · Koovela` }];
}

const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents ?? 0) / 100);

export default function PublicServiceDetail() {
  const { slug, item } = useLoaderData<typeof loader>();
  const hidePrice = item.price_display === 'never';

  return (
    <>
      <main id="conteudo" className="kv-main kv-stack" data-screen-code="W08">
        <p>
          <Link to={`/${slug}`} className="kv-auth-link">
            ← {t('public.back_to_business')}
          </Link>
        </p>
        <div className="kv-panel kv-stack">
          <h1>{item.name}</h1>
          <p className="kv-muted">{t('public.duration_min', { min: item.duration_min })}</p>
          {item.photos && item.photos.length > 0 ? (
            <div className="kv-row">
              {item.photos.map((src, idx) => (
                <img key={`${src}-${idx}`} src={src} alt={item.name} width={220} height={160} loading="lazy" />
              ))}
            </div>
          ) : null}
          {!hidePrice && item.price ? (
            <p data-testid="item-price">
              <strong>
                {item.price_kind === 'from'
                  ? t('public.price_from', { value: brl(item.price.amount_cents) })
                  : Number(item.price.amount_cents) === 0
                    ? t('public.price_free')
                    : brl(item.price.amount_cents)}
              </strong>
              {item.savings ? ` · ${t('public.savings', { value: brl(item.savings.amount_cents) })}` : ''}
            </p>
          ) : null}
          {hidePrice ? <p data-testid="no-price">{t('public.health_no_price')}</p> : null}
          {item.description ? <p>{item.description}</p> : null}

          {item.steps && item.steps.length > 0 ? (
            <section className="kv-stack">
              <h2>{t('public.combo_steps')}</h2>
              <ol className="kv-plain kv-stack">
                {item.steps.map((st) => (
                  <li key={`${st.position}-${st.service_id}`}>
                    {st.position + 1}. {st.name} · {t('public.duration_min', { min: st.duration_min })}
                  </li>
                ))}
              </ol>
            </section>
          ) : null}

          {item.sessions ? (
            <section className="kv-stack">
              <h2>{t('public.refund_policy')}</h2>
              <p>
                {t('public.sessions_count', { count: item.sessions })} ·{' '}
                {t('public.validity_days', { days: item.validity_days ?? 90 })}
              </p>
              {!hidePrice && item.price_per_session ? (
                <p>{t('public.price_per_session', { value: brl(item.price_per_session.amount_cents) })}</p>
              ) : null}
              <p className="kv-muted">{t('public.refund_cdc')}</p>
              <p className="kv-muted">
                {item.refund_rule === 'none'
                  ? t('public.refund_none')
                  : item.refund_rule === 'proportional_minus_fee' && !hidePrice && item.refund_fee
                    ? t('public.refund_proportional_fee', { fee: brl(item.refund_fee.amount_cents) })
                    : t('public.refund_proportional')}
              </p>
            </section>
          ) : null}

          {item.branches.length > 0 ? (
            <section className="kv-stack">
              <h2>{t('public.offered_at')}</h2>
              <ul className="kv-plain kv-chips">
                {item.branches.map((br) => (
                  <li key={br.branch_id} className="kv-chip">
                    {br.name}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {item.kind === 'service' || item.kind === 'combo' ? (
            <p>
              <Link
                to={`/${slug}/agendar?kind=${item.kind}&item_id=${item.id}${item.branches[0]?.branch_id ? `&branch_id=${item.branches[0].branch_id}` : ''}`}
                className="kv-auth-link"
              >
                {t('appointments.choose_slot_and_book')}
              </Link>
            </p>
          ) : (
            <p className="kv-muted">{t('public.book_soon')}</p>
          )}
        </div>
      </main>
      <footer className="kv-footer">
        <ApiStatus />
      </footer>
    </>
  );
}
