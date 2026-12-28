import { useCallback, useEffect, useId, useState } from 'react';
import { Link, useLoaderData, useLocation, useNavigate, useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { getConsumerAvailability } from '@koovela/sdk/scheduling';
import { getOffer, joinWaitlist, leaveWaitlist, listMyWaitlist, type Offer, type WaitlistEntry } from '@koovela/sdk/waitlist';
import { isIdleOffer, offerClosedReason, type OfferClosed } from '@koovela/sdk/waitlist-offer';
import { DAY_CHOICES, dayWindowOf, describeWaitlistWish, localIsoDate, WAITLIST_MAX_DAYS, type DayChoice } from '@koovela/sdk/waitlist-period';
import { Alert, Button, Chip, Field, Icon, Skeleton } from '@koovela/ui-web';
import { loadPublicCatalog, loadPublicPage } from '../public-api.ts';
import { normalizeSlug } from '../slug.ts';
import { OfferCard } from '../waitlist-offer.tsx';
import type { Route } from './+types/fila';

/** O que a pessoa estava tentando agendar quando escolheu a fila (veio da W10). */
interface Target {
  readonly slug: string;
  readonly business: string;
  readonly branchId: string;
  readonly itemKind: 'service' | 'combo';
  readonly itemId: string;
  readonly item: string;
  readonly professionalId: string;
}

export async function loader({ request }: Route.LoaderArgs): Promise<{ target: Target | null }> {
  const q = new URL(request.url).searchParams;
  const slug = normalizeSlug(q.get('negocio') ?? '');
  const branchId = q.get('branch_id') ?? '';
  const itemId = q.get('item_id') ?? '';
  if (!slug || !branchId || !itemId) return { target: null };
  const [page, catalog] = await Promise.all([loadPublicPage(request, slug), loadPublicCatalog(request, slug, branchId)]);
  const itemKind = q.get('kind') === 'combo' ? 'combo' : 'service';
  const item = catalog?.groups.flatMap((g) => g.items ?? []).find((i) => i.kind === itemKind && i.id === itemId);
  if (page.kind !== 'page' || !item || !page.body.branches.some((b) => b.branch_id === branchId)) return { target: null };
  return { target: { slug, business: page.body.name, branchId, itemKind, itemId, item: item.name, professionalId: q.get('professional_id') ?? '' } };
}

export function meta() {
  return [{ title: `${t('waitlist.title')} · Koovela` }];
}

type Notice = { readonly tone: 'success' | 'error' | 'info'; readonly text: string; readonly detail?: string };
type Screen = 'loading' | 'ready' | 'login' | 'error';

/**
 * W19 · Fila de espera (spec 014, REQ-FIL-001 a 004; Figma 220:4035): as filas em que a pessoa está, com a
 * posição e a saída, a vaga que abriu para ela (REQ-FIL-013) e o formulário para entrar em outra quando ela vem da escolha de horário (W10).
 */
export default function Waitlist() {
  const { target } = useLoaderData<typeof loader>();
  const location = useLocation();
  const [screen, setScreen] = useState<Screen>('loading');
  const [entries, setEntries] = useState<readonly WaitlistEntry[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [offers, setOffers] = useState<readonly Offer[]>([]);
  const [search] = useSearchParams();
  const asked = search.get('oferta');
  const navigate = useNavigate();
  const loginUrl = `/entrar?volta=${encodeURIComponent(`${location.pathname}${location.search}`)}`;
  const [leaving, setLeaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await listMyWaitlist().catch(() => null);
    if ((r?.status as number | undefined) === 401) return setScreen('login');
    if (r?.status !== 200) return setScreen('error');
    setEntries(r.data.items);
    setOffers(r.data.offers ?? []);
    setScreen('ready');
  }, []);

  /** A vaga saiu da tela e a pessoa vê o porquê; quem estava na fila continua nela. */
  const closeOffer = useCallback(
    async (reason: OfferClosed | 'dismissed', idle = false) => {
      setNotice(
        reason === 'dismissed'
          ? { tone: 'success', text: t(idle ? 'waitlist.idle_dismissed' : 'waitlist.offer_dismissed') }
          : { tone: 'info', text: t(`waitlist.offer_${reason}`), ...(idle ? {} : { detail: t('waitlist.offer_still_waiting') }) },
      );
      await load();
    },
    [load],
  );

  useEffect(() => {
    void load();
    if (!asked) return;
    // Quem veio pelo link do aviso e chegou tarde precisa saber o que houve com a vaga.
    void getOffer(asked)
      .then((r) => {
        const reason = r.status === 200 ? null : offerClosedReason(r.status, (r.data as { code?: string } | undefined)?.code);
        if (reason) void closeOffer(reason);
      })
      .catch(() => undefined);
  }, [load, asked, closeOffer]);

  async function leave(entry: WaitlistEntry) {
    setLeaving(entry.entry_id);
    setNotice(null);
    const r = await leaveWaitlist(entry.entry_id).catch(() => null);
    // 404: a entrada já tinha saído (venceu ou foi encerrada); a lista nova mostra isso.
    const gone = r?.status === 204 || r?.status === 404;
    setNotice(gone ? { tone: 'success', text: t('waitlist.left') } : { tone: 'error', text: t('waitlist.failed') });
    if (gone) await load();
    setLeaving(null);
  }

  if (screen === 'login') {
    return (
      <section className="kv-waitlist" data-screen-code="W19">
        <h1>{t('waitlist.title')}</h1>
        <div className="kv-panel kv-stack">
          <p>{t('waitlist.login_needed')}</p>
          <Button asChild size="lg">
            <Link to={loginUrl}>{t('waitlist.login')}</Link>
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section className="kv-waitlist" data-screen-code="W19" data-with-form={target !== null}>
      <div className="kv-stack">
        <h1>{t('waitlist.title')}</h1>
        {notice ? (
          <Alert tone={notice.tone} title={notice.text}>
            {notice.detail}
          </Alert>
        ) : null}
        {offers.map((o) => (
          <OfferCard key={o.offer_id} offer={o} onClosed={(reason) => void closeOffer(reason, isIdleOffer(o))} onError={(text) => setNotice({ tone: 'error', text })} onLogin={() => void navigate(loginUrl)} />
        ))}
        <h2>{t('waitlist.waiting')}</h2>
        {screen === 'loading' ? (
          <div role="status" aria-label={t('waitlist.loading')}>
            <Skeleton shape="block" />
          </div>
        ) : screen === 'error' ? (
          <Alert tone="error" title={t('waitlist.load_failed')} />
        ) : entries.length === 0 ? (
          <p className="kv-muted">{t('waitlist.empty')}</p>
        ) : (
          <ul className="kv-plain kv-panel kv-stack">
            {entries.map((e) => (
              <li key={e.entry_id} className="kv-waitlist-entry">
                <Icon name="bell" />
                <span>
                  <strong>{t('waitlist.entry', { item: e.item_name, business: e.business_name })}</strong>
                  <small>{describeWaitlistWish(e, t)}</small>
                </span>
                <small>{t('waitlist.position', { position: e.position })}</small>
                <Button type="button" variant="ghost" loading={leaving === e.entry_id} disabled={leaving !== null} aria-label={t('waitlist.leave_named', { item: e.item_name, business: e.business_name })} onClick={() => void leave(e)}>
                  {t('waitlist.leave')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {target ? (
        <JoinForm
          target={target}
          onJoined={async () => {
            setNotice({ tone: 'success', text: t('waitlist.joined') });
            await load();
          }}
        />
      ) : null}
    </section>
  );
}

function JoinForm({ target, onJoined }: { readonly target: Target; readonly onJoined: () => Promise<void> }) {
  const id = useId();
  const [professionals, setProfessionals] = useState<readonly { professional_id: string; display_name: string }[]>([]);
  const [professionalId, setProfessionalId] = useState(target.professionalId);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [day, setDay] = useState<DayChoice>('any');
  const [time, setTime] = useState('');
  const [limits, setLimits] = useState<{ readonly min: string; readonly max: string } | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Datas do aparelho só depois de montar: o servidor pode estar em outro fuso.
  useEffect(() => {
    setLimits({ min: localIsoDate(), max: localIsoDate(WAITLIST_MAX_DAYS) });
    setFrom(localIsoDate());
    setTo(localIsoDate(7));
    setKey(globalThis.crypto.randomUUID());
    void getConsumerAvailability(target.slug, { branch_id: target.branchId, item_kind: target.itemKind, item_id: target.itemId, from: localIsoDate(), days: 1 })
      .then((r) => {
        if (r.status === 200) setProfessionals((r.data as unknown as { professionals?: { professional_id: string; display_name: string }[] }).professionals ?? []);
      })
      .catch(() => undefined);
  }, [target.slug, target.branchId, target.itemKind, target.itemId]);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const r = await joinWaitlist(
        target.slug,
        { branch_id: target.branchId, item_kind: target.itemKind, item_id: target.itemId, professional_id: professionalId || null, period_from: from, period_to: to, day_window: dayWindowOf(day, time) },
        { headers: { 'Idempotency-Key': key } },
      );
      if (r.status === 201) {
        // Chave nova: entrar em outra fila é outro pedido; tocar duas vezes no mesmo, não.
        setKey(globalThis.crypto.randomUUID());
        await onJoined();
      } else setError((r.data as { detail?: string } | undefined)?.detail ?? t('waitlist.failed'));
    } catch {
      setError(t('waitlist.failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="kv-panel kv-stack kv-waitlist-form"
      aria-labelledby={`${id}-title`}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 id={`${id}-title`}>{t('waitlist.join_title')}</h2>
      <p className="kv-muted">{t('waitlist.entry', { item: target.business, business: target.item })}</p>
      <div className="kv-field">
        <label htmlFor={`${id}-professional`}>{t('waitlist.professional')}</label>
        <select id={`${id}-professional`} className="kv-select" value={professionals.some((p) => p.professional_id === professionalId) ? professionalId : ''} onChange={(e) => setProfessionalId(e.target.value)}>
          <option value="">{t('waitlist.anyone')}</option>
          {professionals.map((p) => (
            <option key={p.professional_id} value={p.professional_id}>
              {p.display_name}
            </option>
          ))}
        </select>
      </div>
      <div className="kv-waitlist-dates">
        <Field label={t('waitlist.from')} type="date" required min={limits?.min} max={limits?.max} value={from} onChange={(e) => setFrom(e.target.value)} />
        <Field label={t('waitlist.to')} type="date" required min={from || limits?.min} max={limits?.max} value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <p className="kv-muted">{t('waitlist.max_days')}</p>
      <div className="kv-stack" role="group" aria-labelledby={`${id}-day`}>
        <p id={`${id}-day`} className="kv-muted">
          {t('waitlist.day_part')}
        </p>
        <div className="kv-chips">
          {DAY_CHOICES.map((c) => (
            <Chip key={c} label={t(`waitlist.day_${c}`)} selected={day === c} onClick={() => setDay(c)} />
          ))}
        </div>
      </div>
      {day === 'exact' ? <Field label={t('waitlist.exact_time')} type="time" required value={time} onChange={(e) => setTime(e.target.value)} /> : null}
      {error ? <Alert tone="error" title={error} /> : null}
      <Button type="submit" variant="dark" size="lg" loading={busy} disabled={busy || !key}>
        {t('waitlist.join')}
      </Button>
    </form>
  );
}
