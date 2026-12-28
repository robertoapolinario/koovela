import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, data, useLoaderData, useNavigate, useSearchParams } from 'react-router';
import { formatAverage, t } from '@koovela/i18n';
import { apiBaseFromHost } from '@koovela/sdk';
import { evaluateFlagsForClient } from '@koovela/sdk/backoffice';
import {
  confirmMyAppointment,
  createDraftAppointment,
  getMyAppointment,
  type Appointment,
} from '@koovela/sdk/appointments';
import { listMyBalances } from '@koovela/sdk/payments';
import { getConsumerAvailability } from '@koovela/sdk/scheduling';
import { ApiStatus, Button, Icon } from '@koovela/ui-web';
import { appOriginFromLocation, isAppHost } from '../host.ts';
import { OfferOptinQuestion } from '../offer-optin.tsx';
import { loadPublicCatalog, loadPublicPage, loadPublicRatings } from '../public-api.ts';
import { localDateIso } from '../lib/local-date.ts';
import { normalizeSlug } from '../slug.ts';
import type { Route } from './+types/book';

const fmtDateTime = (iso: string, timeZone: string) => new Date(iso).toLocaleString('pt-BR', { timeZone });
const fmtTime = (iso: string, timeZone = 'America/Sao_Paulo') =>
  new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone });

/**
 * W10 · Escolha de profissional/horário, reserva temporária (10 min) e confirmação com observação (Spec 009);
 * com saldo no estabelecimento, oferece usar uma sessão do pacote no lugar do pagamento (Spec 012 US8, T057).
 */
export async function loader({ params, request }: Route.LoaderArgs) {
  if (isAppHost(request)) throw data(null, { status: 404 });
  const slug = normalizeSlug(params.slug ?? '');
  const page = await loadPublicPage(request, slug);
  if (page.kind !== 'page') throw data(null, { status: 404 });
  const url = new URL(request.url);
  const branchId = url.searchParams.get('branch_id') ?? page.body.branches[0]?.branch_id ?? '';
  const [catalog, ratings] = await Promise.all([loadPublicCatalog(request, slug, branchId || undefined), loadPublicRatings(request, slug)]);
  return { slug, business: page.body, catalog, ratings };
}

export function meta({ data: d }: Route.MetaArgs) {
  return [{ title: d?.business ? `Agendar · ${d.business.name} · Koovela` : 'Agendar · Koovela' }];
}

const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents ?? 0) / 100);

export default function BookAppointment() {
  const { slug, business, catalog, ratings } = useLoaderData<typeof loader>();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const initialKind = (search.get('kind') === 'combo' ? 'combo' : 'service') as 'service' | 'combo';
  const flatItems = useMemo(() => {
    const out: { kind: 'service' | 'combo'; id: string; name: string; duration_min: number }[] = [];
    for (const g of catalog?.groups ?? []) {
      for (const it of g.items ?? []) {
        if (it.kind === 'service' || it.kind === 'combo') {
          out.push({ kind: it.kind, id: it.id, name: it.name, duration_min: it.duration_min });
        }
      }
    }
    return out;
  }, [catalog]);

  /** Nota de quem atende, na escolha (W09; spec 016): " · ★ 4,9 (86)", ou nada com poucas avaliações. */
  const ratingSuffix = (id: string): string => {
    const rating = ratings?.professionals.find((r) => r.professional_id === id);
    return rating?.average ? ` · ★ ${t('review.public_rating', { average: formatAverage(rating.average), count: rating.count_12m })}` : '';
  };

  const [branchId, setBranchId] = useState(search.get('branch_id') ?? business.branches[0]?.branch_id ?? '');
  const [itemKind, setItemKind] = useState<'service' | 'combo'>(initialKind);
  const [itemId, setItemId] = useState(search.get('item_id') ?? flatItems[0]?.id ?? '');
  const [dateIso, setDateIso] = useState(
    () => search.get('date') ?? localDateIso(new Date(), business.branches[0]?.timezone || 'America/Sao_Paulo'),
  );
  const [professionalId, setProfessionalId] = useState<string>(() => search.get('professional_id') ?? '');
  const [slots, setSlots] = useState<{ start: string; professional_ids: string[] }[]>([]);
  const [pros, setPros] = useState<{ professional_id: string; display_name: string }[]>([]);
  const [selectedStart, setSelectedStart] = useState<string>('');
  const [draft, setDraft] = useState<Appointment | null>(null);
  const [confirmed, setConfirmed] = useState<Appointment | null>(null);
  const [note, setNote] = useState('');
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Sessões de pacote do consumidor neste estabelecimento (spec 012 US8, T057); vazio sem login.
  const [balances, setBalances] = useState<readonly { account_id: string; available: number }[]>([]);
  const [balanceAccountId, setBalanceAccountId] = useState('');
  const autoHeldRef = useRef(false);
  // Fila de espera (spec 014): o cartão só aparece com `scheduling.waitlist` ligada para o estabelecimento.
  const [waitlistOn, setWaitlistOn] = useState(false);
  useEffect(() => {
    void evaluateFlagsForClient({ slug })
      .then((r) => setWaitlistOn(r.status === 200 && r.data.flags['scheduling.waitlist'] === true))
      .catch(() => undefined);
  }, [slug]);
  const waitlistUrl = () => {
    const q = new URLSearchParams({ negocio: slug, branch_id: branchId, kind: itemKind, item_id: itemId, ...(professionalId ? { professional_id: professionalId } : {}) });
    return `${typeof window === 'undefined' ? '' : appOriginFromLocation(window.location)}/fila?${q.toString()}`;
  };

  const authRedirectUrl = useCallback(
    (path: '/entrar' | '/perfil/etapa-2', slotIso?: string) => {
      const returnUrl = new URL(window.location.href);
      returnUrl.searchParams.set('branch_id', branchId);
      returnUrl.searchParams.set('kind', itemKind);
      returnUrl.searchParams.set('item_id', itemId);
      returnUrl.searchParams.set('date', dateIso);
      if (professionalId) returnUrl.searchParams.set('professional_id', professionalId);
      else returnUrl.searchParams.delete('professional_id');
      if (slotIso) returnUrl.searchParams.set('slot', slotIso);
      else returnUrl.searchParams.delete('slot');
      return `${appOriginFromLocation(window.location)}${path}?volta=${encodeURIComponent(returnUrl.toString())}`;
    },
    [branchId, itemKind, itemId, dateIso, professionalId],
  );

  useEffect(() => {
    if (!branchId || !itemId) return;
    setErrorMsg(null);
    setAuthUrl(null);
    void getConsumerAvailability(slug, {
      branch_id: branchId,
      item_kind: itemKind,
      item_id: itemId,
      from: dateIso,
      days: 1,
      ...(professionalId ? { professional_id: professionalId } : {}),
    })
      .then((r) => {
        if (r.status === 200) {
          const d = r.data as unknown as {
            professionals?: { professional_id: string; display_name: string }[];
            days?: { starts: { start: string; professional_ids?: string[] }[] }[];
          };
          setPros(d.professionals ?? []);
          const dayStarts = (d.days?.[0]?.starts ?? []).map((s) => ({
            start: s.start,
            professional_ids: s.professional_ids ?? [],
          }));
          setSlots(dayStarts);
        }
      })
      .catch(() => setSlots([]));
  }, [slug, branchId, itemKind, itemId, dateIso, professionalId]);

  useEffect(() => {
    if (!draft?.hold_expires_at || confirmed) {
      setSecondsLeft(null);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.floor((Date.parse(draft.hold_expires_at!) - Date.now()) / 1000));
      setSecondsLeft(rem);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [draft, confirmed]);

  useEffect(() => {
    void listMyBalances(slug)
      .then((r) => {
        if (r.status !== 200 || !Array.isArray(r.data?.items)) return;
        setBalances((r.data.items as { account_id: string; available: number }[]).filter((b) => b.available > 0));
      })
      .catch(() => undefined);
  }, [slug]);

  const holdSlot = useCallback(
    async (startIso: string, auto = false) => {
      setBusy(true);
      setErrorMsg(null);
      setAuthUrl(null);
      setSelectedStart(startIso);
      try {
        const r = await createDraftAppointment(
          slug,
          {
            branch_id: branchId,
            item_kind: itemKind,
            item_id: itemId,
            professional_id: professionalId || null,
            start: startIso,
            src: 'direct',
            channel: 'consumer_web',
            ...(balanceAccountId ? { balance_account_id: balanceAccountId } : {}),
          },
          { headers: { 'Idempotency-Key': crypto.randomUUID() } },
        );
        if (r.status === 201) {
          setDraft(r.data);
          return;
        }
        const p = r.data as { code?: string; detail?: string };
        const status: number = r.status;
        if (status === 401) {
          const target = authRedirectUrl('/entrar', startIso);
          if (!auto) {
            window.location.assign(target);
            return;
          }
          setAuthUrl(target);
          setErrorMsg('Entre com seu celular para concluir a reserva deste horário.');
          return;
        }
        if (status === 403 && p.code === 'identity.stage2_required') {
          window.location.assign(authRedirectUrl('/perfil/etapa-2', startIso));
          return;
        }
        setErrorMsg(p.detail ?? 'Não foi possível reservar este horário. Escolha outro.');
      } catch {
        setErrorMsg('Erro de comunicação ao reservar horário.');
      } finally {
        setBusy(false);
      }
    },
    [slug, branchId, itemKind, itemId, professionalId, authRedirectUrl, balanceAccountId],
  );

  useEffect(() => {
    const pendingSlot = search.get('slot');
    if (!pendingSlot || autoHeldRef.current || draft || confirmed || !branchId || !itemId) return;
    autoHeldRef.current = true;
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('slot');
    window.history.replaceState(null, '', cleanUrl.toString());
    void holdSlot(pendingSlot, true);
  }, [search, draft, confirmed, branchId, itemId, holdSlot]);

  // Vaga aceita na fila de espera (spec 014): o horário já está seguro, falta só revisar e confirmar.
  const held = search.get('reserva');
  useEffect(() => {
    if (!held) return;
    void getMyAppointment(held)
      .then((r) => {
        if (r.status === 200 && r.data.state === 'PENDENTE_PAGAMENTO') void navigate(`/${slug}/agendar/pagamento?appointment_id=${encodeURIComponent(held)}`, { replace: true });
        else if (r.status === 200 && r.data.state === 'CONFIRMADO') setConfirmed(r.data);
        else if (r.status === 200 && r.data.state === 'RASCUNHO') {
          setBranchId(r.data.branch_id);
          setItemKind(r.data.item_kind);
          setItemId(r.data.item_id);
          setDraft(r.data);
        } else setErrorMsg(t('waitlist.offer_hold_gone'));
      })
      .catch(() => setErrorMsg(t('waitlist.offer_hold_gone')));
  }, [held, navigate, slug]);

  async function confirmBooking() {
    if (!draft) return;
    setBusy(true);
    setErrorMsg(null);
    setAuthUrl(null);
    try {
      const r = await confirmMyAppointment(
        draft.appointment_id,
        {
          note: note.trim() || null,
          policy_version_ack: draft.frozen?.policy_version_id ?? null,
        },
        { headers: { 'Idempotency-Key': crypto.randomUUID() } },
      );
      if (r.status === 200) {
        if (r.data.state === 'PENDENTE_PAGAMENTO') {
          void navigate(`/${slug}/agendar/pagamento?appointment_id=${encodeURIComponent(r.data.appointment_id)}`);
          return;
        }
        setConfirmed(r.data);
        return;
      }
      const p = r.data as { code?: string; detail?: string };
      const status: number = r.status;
      if (status === 401) {
        window.location.assign(authRedirectUrl('/entrar', draft.start_at));
        return;
      }
      if (status === 403 && p.code === 'identity.stage2_required') {
        window.location.assign(authRedirectUrl('/perfil/etapa-2', draft.start_at));
        return;
      }
      setErrorMsg(p.detail ?? 'Não foi possível confirmar o agendamento.');
    } catch {
      setErrorMsg('Erro ao confirmar o agendamento.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <main id="conteudo" className="kv-main kv-stack" data-screen-code="W10">
        <p>
          <Link to={`/${slug}`} className="kv-auth-link">
            {t('appointments.back_to_business', { name: business.name })}
          </Link>
        </p>
        <div className="kv-panel kv-stack">
          <h1>{t('appointments.book_at', { name: business.name })}</h1>

          {confirmed ? (
            <section className="kv-stack" data-testid="booking-confirmed">
              <h2>{t('appointments.booking_confirmed')}</h2>
              <p>
                {t('appointments.service_with_pro', {
                  service: confirmed.service_name,
                  professional: confirmed.professional.display_name,
                })}
              </p>
              <p>{fmtDateTime(confirmed.start_at, confirmed.timezone)}</p>
              {confirmed.branch?.address_full ? (
                <p data-testid="confirmed-address">
                  {t('appointments.address_value', { address: confirmed.branch.address_full })}
                </p>
              ) : null}
              <div className="kv-row">
                <Button asChild variant="secondary" data-testid="booking-repeat">
                  <a
                    href={
                      typeof window !== 'undefined'
                        ? `${appOriginFromLocation(window.location)}/appointments/${confirmed.appointment_id}?repeat=1`
                        : `/appointments/${confirmed.appointment_id}?repeat=1`
                    }
                  >
                    {t('series.repeat_title')}
                  </a>
                </Button>
                <a
                  className="kv-auth-link"
                  href={
                    typeof window !== 'undefined'
                      ? `${appOriginFromLocation(window.location)}/appointments/${confirmed.appointment_id}`
                      : `/appointments/${confirmed.appointment_id}`
                  }
                >
                  {t('appointments.view_details')}
                </a>
                <a
                  className="kv-auth-link"
                  href={
                    typeof window !== 'undefined'
                      ? `${apiBaseFromHost(window.location.hostname, window.location.protocol)}/v1/consumer/appointments/${confirmed.appointment_id}/ics`
                      : `#`
                  }
                >
                  {t('appointments.add_to_calendar')}
                </a>
              </div>
              {confirmed.business_id ? <OfferOptinQuestion businessId={confirmed.business_id} /> : null}
            </section>
          ) : draft ? (
            <section className="kv-stack" data-testid="booking-summary">
              <h2>{t('appointments.confirm_booking')}</h2>
              <p>
                {t('appointments.service_dot_pro', {
                  service: draft.service_name,
                  professional: draft.professional.display_name,
                })}
              </p>
              <p>{t('appointments.time_label', { time: fmtDateTime(draft.start_at, draft.timezone) })}</p>
              {draft.payment_source?.kind === 'balance' ? (
                <p data-testid="draft-package-session">{t('payments.balance_paid_with_session')}</p>
              ) : business.price_display !== 'never' && draft.price ? (
                <p data-testid="draft-price">{t('appointments.price_label', { price: brl(draft.price.amount_cents) })}</p>
              ) : null}
              {secondsLeft !== null ? (
                <p className="kv-muted" data-testid="hold-countdown">
                  {t('appointments.hold_countdown', {
                    time: `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`,
                  })}
                </p>
              ) : null}
              <p className="kv-muted">{draft.policy_consequences?.text}</p>
              <label className="kv-field">
                <span>{t('appointments.note_field_label')}</span>
                <textarea
                  className="kv-input"
                  rows={3}
                  maxLength={300}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </label>
              {errorMsg ? (
                <p role="alert" className="kv-danger">
                  {errorMsg}
                </p>
              ) : null}
              <div className="kv-row">
                <Button type="button" variant="primary" onClick={() => void confirmBooking()} disabled={busy || secondsLeft === 0}>
                  {t('appointments.confirm_booking')}
                </Button>
                <Button type="button" variant="secondary" onClick={() => setDraft(null)} disabled={busy}>
                  {t('appointments.change_slot')}
                </Button>
              </div>
            </section>
          ) : (
            <section className="kv-stack">
              <div className="kv-row">
                <label className="kv-field">
                  <span>{t('appointments.branch_label')}</span>
                  <select className="kv-select" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                    {business.branches.map((b) => (
                      <option key={b.branch_id} value={b.branch_id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>
                {flatItems.length > 0 ? (
                  <label className="kv-field">
                    <span>{t('appointments.item_label')}</span>
                    <select
                      className="kv-select"
                      value={itemId}
                      onChange={(e) => {
                        const found = flatItems.find((i) => i.id === e.target.value);
                        setItemId(e.target.value);
                        if (found) setItemKind(found.kind);
                      }}
                    >
                      {flatItems.map((it) => (
                        <option key={it.id} value={it.id}>
                          {t('appointments.item_option', { name: it.name, duration: it.duration_min })}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <label className="kv-field">
                  <span>{t('appointments.professional_label')}</span>
                  <select className="kv-select" value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}>
                    <option value="">{t('appointments.no_preference')}</option>
                    {pros.map((p) => (
                      <option key={p.professional_id} value={p.professional_id}>
                        {p.display_name}
                        {ratingSuffix(p.professional_id)}
                      </option>
                    ))}
                  </select>
                </label>
                {balances.length > 0 ? (
                  <label className="kv-field">
                    <span>{t('payments.balance_source_label')}</span>
                    <select
                      className="kv-select"
                      data-testid="balance-source"
                      value={balanceAccountId}
                      onChange={(e) => setBalanceAccountId(e.target.value)}
                    >
                      <option value="">{t('payments.balance_pay_normally')}</option>
                      {balances.map((b) => (
                        <option key={b.account_id} value={b.account_id}>
                          {t('payments.balance_use_option', { available: b.available })}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                <label className="kv-field">
                  <span>{t('appointments.date_label')}</span>
                  <input type="date" className="kv-input" value={dateIso} onChange={(e) => setDateIso(e.target.value)} />
                </label>
              </div>

              {errorMsg ? (
                <div role="alert" className="kv-stack">
                  <p className="kv-danger">{errorMsg}</p>
                  {authUrl ? (
                    <p>
                      <a className="kv-auth-link" href={authUrl} data-testid="book-auth-link">
                        {t('auth.otp.title_login')}
                      </a>
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="kv-stack">
                <h2>{t('appointments.available_slots')}</h2>
                {slots.length === 0 ? (
                  <p className="kv-muted">{t('appointments.no_slots_date')}</p>
                ) : (
                  <div className="kv-row" data-testid="slot-list">
                    {slots.map((s) => (
                      <Button
                        key={s.start}
                        type="button"
                        variant={selectedStart === s.start ? 'primary' : 'secondary'}
                        onClick={() => void holdSlot(s.start)}
                        disabled={busy}
                      >
                        {fmtTime(
                          s.start,
                          business.branches.find((b) => b.branch_id === branchId)?.timezone,
                        )}
                      </Button>
                    ))}
                  </div>
                )}
                {waitlistOn && branchId && itemId ? (
                  <a className="kv-waitlist-card" href={waitlistUrl()} data-testid="waitlist-card">
                    <Icon name="bell" />
                    <span>
                      <strong>{t('waitlist.card_title')}</strong>
                      <small>{t('waitlist.card_body')}</small>
                    </span>
                  </a>
                ) : null}
              </div>
            </section>
          )}
        </div>
      </main>
      <footer className="kv-footer">
        <ApiStatus />
      </footer>
    </>
  );
}
