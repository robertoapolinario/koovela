import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { apiBaseFromHost } from '@koovela/sdk';
import {
  cancelMyAppointment,
  getMyAppointment,
  rescheduleMyAppointment,
  type Appointment,
} from '@koovela/sdk/appointments';
import { policyNoticeKey } from '@koovela/sdk/appointment-policy';
import { getMyReview } from '@koovela/sdk/reviews';
import { changeOccurrence, createSeriesFromAppointment, listMySeries, type Series, type SeriesInput } from '@koovela/sdk/series';
import {
  authorizeCardForRecurring,
  loadSeriesCards,
  loadSeriesPackages,
  type SeriesCard,
  type SeriesPackage,
} from '@koovela/sdk/series-payment';
import { Alert, Button } from '@koovela/ui-web';
import { AppointmentCareNotes } from '../components/AppointmentCareNotes.tsx';

const FREQUENCIES: readonly SeriesInput['frequency'][] = ['weekly', 'every_2_weeks', 'every_3_weeks', 'every_4_weeks', 'monthly_by_weekday_position'];
const ENDS: readonly SeriesInput['ends'][] = ['after_n', 'on_date', 'never'];
/** O pacote só aparece para quem tem sessões no estabelecimento (T048; REQ-SER-004). */
const PAYMENTS: readonly SeriesInput['payment_mode'][] = ['on_site', 'deposit_per_occurrence', 'package'];
/** Volta da confirmação (W10/W13) com o formulário de repetir já aberto. */
const REPEAT_PARAM = 'repeat';

const SCOPES = ['this', 'this_and_following', 'whole_series'] as const;
type Scope = (typeof SCOPES)[number];
const FEES_ACK_CODE = 'series.fees_ack_required';

/** Ocorrência da série a que este agendamento pertence (a lista "Minhas séries" traz o agendamento de cada vez). */
function findSeriesRef(items: readonly Series[], appointmentId: string): { seriesId: string; sequence: number } | null {
  for (const s of items) {
    const o = s.occurrences.find((x) => x.appointment_id === appointmentId);
    if (o?.sequence) return { seriesId: s.series_id, sequence: o.sequence };
  }
  return null;
}

const fmtDateTime = (iso: string, timeZone: string) => new Date(iso).toLocaleString('pt-BR', { timeZone });

export function meta() {
  return [{ title: 'Detalhe do agendamento · Koovela' }];
}

/**
 * W11 · Detalhe do agendamento do consumidor, com subfluxos W14 (Remarcar) e W15 (Cancelar) (Spec 009)
 * e "Repetir" (Spec 013, T016): transforma o agendamento confirmado em série recorrente. Quando o
 * agendamento é uma vez de série, remarcar e cancelar pedem o alcance ("só esta" por padrão) e o total
 * de multas antes de cancelar mais de uma vez (Spec 013 US3, T026; REQ-SER-030/032).
 */
export default function AppointmentDetail() {
  const { appointment_id } = useParams();
  const navigate = useNavigate();
  const careNotesOn = useFlag('engagement.care_notes');
  const [params] = useSearchParams();
  const [appt, setAppt] = useState<Appointment | null>(null);
  const [mode, setMode] = useState<'view' | 'reschedule' | 'cancel' | 'repeat'>('view');
  const [packages, setPackages] = useState<readonly SeriesPackage[]>([]);
  const [cards, setCards] = useState<readonly SeriesCard[]>([]);
  const [selectedCardId, setSelectedCardId] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [series, setSeries] = useState<SeriesInput>({ frequency: 'weekly', ends: 'after_n', after_n: 10, payment_mode: 'on_site' });
  const [newStart, setNewStart] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [ack, setAck] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [seriesRef, setSeriesRef] = useState<{ seriesId: string; sequence: number } | null>(null);
  const [scope, setScope] = useState<Scope>('this');
  const [feesAck, setFeesAck] = useState(false);
  const [feesWarning, setFeesWarning] = useState<string | null>(null);

  /** Spec 016: atendimento concluído pode ser avaliado por iniciativa própria (REQ-AVA-005); a API responde 404 com a função desligada. */
  const [reviewLink, setReviewLink] = useState<'open' | 'open_existing' | null>(null);

  const load = useCallback(async () => {
    if (!appointment_id) return;
    const r = await getMyAppointment(appointment_id);
    if (r.status === 200) {
      setAppt(r.data);
      if (params.get(REPEAT_PARAM) && r.data.state === 'CONFIRMADO') setMode('repeat');
      if (r.data.business?.slug) void loadSeriesPackages(r.data.business.slug, t('series.package_choice')).then((all) => setPackages(all.filter((p) => p.available > 0)));
      void loadSeriesCards().then((list) => {
        setCards(list);
        const firstUnconsented = list.find((c) => !c.consent_recurring_at && c.card_id);
        if (firstUnconsented?.card_id) setSelectedCardId(firstUnconsented.card_id);
      });
    }
    if (r.status === 200 && r.data.state === 'CONCLUIDO') {
      const review = await getMyReview(appointment_id).catch(() => null);
      if (review?.status === 200) setReviewLink(review.data.review ? 'open_existing' : review.data.can_review ? 'open' : null);
    }
    const sr = await listMySeries().catch(() => null);
    const items = ((sr?.status === 200 ? sr.data : null) as { items?: Series[] } | null)?.items ?? [];
    setSeriesRef(findSeriesRef(items, appointment_id));
  }, [appointment_id, params]);

  async function doSeriesChange(action: 'reschedule' | 'cancel') {
    if (!seriesRef) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const r = await changeOccurrence(
        seriesRef.seriesId,
        seriesRef.sequence,
        action,
        action === 'reschedule' ? { scope, start: new Date(newStart).toISOString() } : { scope, fees_ack: feesAck },
        { headers: { 'Idempotency-Key': crypto.randomUUID() } },
      );
      if (r.status === 200) {
        void navigate('/series');
        return;
      }
      const problem = r.data as unknown as { code?: string; detail?: string } | undefined;
      if (problem?.code === FEES_ACK_CODE) setFeesWarning(problem.detail ?? null);
      else setErrorMsg(problem?.detail ?? t('series.scope'));
    } finally {
      setBusy(false);
    }
  }

  const scopeField = seriesRef ? (
    <fieldset className="kv-stack" data-testid="series-scope">
      <legend>{t('series.scope')}</legend>
      {SCOPES.map((v) => (
        <label key={v} className="kv-check">
          <input type="radio" name="series_scope" checked={scope === v} onChange={() => setScope(v)} />
          <span>{t(`series.scope_${v}`)}</span>
        </label>
      ))}
    </fieldset>
  ) : null;

  useEffect(() => {
    void load();
  }, [load]);

  async function doReschedule() {
    if (!appointment_id || !newStart) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const r = await rescheduleMyAppointment(
        appointment_id,
        { start: new Date(newStart).toISOString() },
        { headers: { 'Idempotency-Key': crypto.randomUUID() } },
      );
      if (r.status === 200) {
        void navigate(`/appointments/${r.data.appointment_id}`);
      } else {
        setErrorMsg((r.data as { detail?: string }).detail ?? 'Falha ao remarcar.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function doCancel() {
    if (!appointment_id) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const r = await cancelMyAppointment(
        appointment_id,
        { reason: cancelReason.trim() || null, consequence_ack: ack },
        { headers: { 'Idempotency-Key': crypto.randomUUID() } },
      );
      if (r.status === 200) {
        setAppt(r.data);
        setMode('view');
      } else {
        setErrorMsg((r.data as { detail?: string }).detail ?? 'Falha ao cancelar.');
      }
    } finally {
      setBusy(false);
    }
  }

  const consentedCard = cards.find((c) => Boolean(c.consent_recurring_at)) ?? null;
  const unconsentedCards = consentedCard ? [] : cards.filter((c) => !c.consent_recurring_at && Boolean(c.card_id));

  async function authorizeSavedCard() {
    const targetId = selectedCardId || unconsentedCards[0]?.card_id;
    if (!targetId) return;
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const r = await authorizeCardForRecurring(targetId);
      if (r.ok) {
        setCards((prev) =>
          prev.map((c) => (c.card_id === targetId ? { ...c, consent_recurring_at: r.consent_recurring_at } : c)),
        );
        setSeries((prev) => ({ ...prev, authorize_auto_charge: true }));
        setAuthNotice(t('series.payment_authorize_saved_card_ok'));
      } else {
        setAuthError(r.detail ?? t('series.payment_authorize_saved_card_error'));
      }
    } finally {
      setAuthBusy(false);
    }
  }

  function setPaymentMode(payment_mode: SeriesInput['payment_mode']) {
    const { package_account_id: _account, authorize_auto_charge: _authorized, ...rest } = series;
    const first = packages[0]?.account_id;
    setSeries({ ...rest, payment_mode, ...(payment_mode === 'package' && first ? { package_account_id: first } : {}) });
  }

  async function doRepeat() {
    if (!appointment_id) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const r = await createSeriesFromAppointment(appointment_id, series, { headers: { 'Idempotency-Key': crypto.randomUUID() } });
      if (r.status === 201) {
        void navigate('/series?created=1');
      } else {
        setErrorMsg((r.data as unknown as { detail?: string } | undefined)?.detail ?? t('series.repeat_title'));
      }
    } finally {
      setBusy(false);
    }
  }

  const policyNotice = appt ? policyNoticeKey(appt) : null;

  if (!appt) {
    return (
      <section className="kv-panel" data-screen-code="W11">
        <p className="kv-muted">{t('appointments.loading_appointment')}</p>
      </section>
    );
  }

  return (
    <section
      className="kv-panel kv-stack"
      data-screen-code={mode === 'reschedule' ? 'W14' : mode === 'cancel' ? 'W15' : 'W11'}
    >
      <p>
        <Link to="/appointments" className="kv-auth-link">
          {t('appointments.back_to_my_appointments')}
        </Link>
      </p>
      <h1>{appt.service_name}</h1>
      <p>
        <strong>{appt.business?.name}</strong> — {appt.branch?.name}
      </p>
      <p>
        {t('appointments.time_and_pro', {
          time: fmtDateTime(appt.start_at, appt.timezone),
          professional: appt.professional.display_name,
        })}
      </p>
      <p>{t('appointments.state_label', { state: appt.state })}</p>
      {careNotesOn && appt.state === 'CONCLUIDO' ? <AppointmentCareNotes appointmentId={appt.appointment_id} businessId={appt.business_id} /> : null}
      {appt.branch?.address_full ? (
        <p data-testid="detail-address">{t('appointments.address_value', { address: appt.branch.address_full })}</p>
      ) : (
        <p className="kv-muted" data-testid="detail-address-hidden">
          {appt.branch?.neighborhood ?? t('appointments.address_after_confirm')}
        </p>
      )}
      <p className="kv-muted">{appt.policy_consequences?.text}</p>
      {policyNotice ? <p data-testid="w15-policy-notice">{t(policyNotice)}</p> : null}

      {errorMsg ? (
        <p role="alert" className="kv-danger">
          {errorMsg}
        </p>
      ) : null}

      {mode === 'view' ? (
        <div className="kv-row">
          {appt.allowed_actions.includes('add_to_calendar') ? (
            <a
              className="kv-auth-link"
              href={
                typeof window !== 'undefined'
                  ? `${apiBaseFromHost(window.location.hostname, window.location.protocol)}/v1/consumer/appointments/${appt.appointment_id}/ics`
                  : `#`
              }
            >
              {t('appointments.add_to_calendar')}
            </a>
          ) : null}
          {appt.allowed_actions.includes('reschedule') ? (
            <Button type="button" variant="secondary" onClick={() => setMode('reschedule')}>
              {t('appointments.reschedule')}
            </Button>
          ) : null}
          {appt.allowed_actions.includes('cancel') ? (
            <Button type="button" variant="secondary" onClick={() => setMode('cancel')}>
              {t('appointments.cancel_appointment')}
            </Button>
          ) : null}
          {reviewLink ? (
            <Link to={`/avaliar/${appt.appointment_id}`} className="kv-auth-link">
              {t(`review.${reviewLink}`)}
            </Link>
          ) : null}
          {appt.state === 'CONFIRMADO' ? (
            <Button type="button" variant="secondary" onClick={() => setMode('repeat')} data-testid="repeat-open">
              {t('series.repeat')}
            </Button>
          ) : null}
        </div>
      ) : mode === 'repeat' ? (
        <div className="kv-stack" data-testid="repeat-panel">
          <h2>{t('series.repeat_title')}</h2>
          <label className="kv-field">
            <span>{t('series.frequency')}</span>
            <select
              className="kv-input"
              value={series.frequency}
              onChange={(e) => setSeries({ ...series, frequency: e.target.value as SeriesInput['frequency'] })}
            >
              {FREQUENCIES.map((f) => (
                <option key={f} value={f}>
                  {t(`series.frequency_${f}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="kv-field">
            <span>{t('series.ends')}</span>
            <select className="kv-input" value={series.ends} onChange={(e) => setSeries({ ...series, ends: e.target.value as SeriesInput['ends'] })}>
              {ENDS.map((v) => (
                <option key={v} value={v}>
                  {t(`series.ends_${v}`)}
                </option>
              ))}
            </select>
          </label>
          {series.ends === 'after_n' ? (
            <label className="kv-field">
              <span>{t('series.after_n')}</span>
              <input
                type="number"
                className="kv-input"
                min={2}
                max={52}
                value={series.after_n ?? 10}
                onChange={(e) => setSeries({ ...series, after_n: Number(e.target.value) })}
              />
            </label>
          ) : null}
          {series.ends === 'on_date' ? (
            <label className="kv-field">
              <span>{t('series.on_date')}</span>
              <input type="date" className="kv-input" value={series.on_date ?? ''} onChange={(e) => setSeries({ ...series, on_date: e.target.value })} />
            </label>
          ) : null}
          <label className="kv-field">
            <span>{t('series.payment')}</span>
            <select
              className="kv-input"
              value={series.payment_mode}
              onChange={(e) => setPaymentMode(e.target.value as SeriesInput['payment_mode'])}
            >
              {PAYMENTS.filter((v) => v !== 'package' || packages.length > 0).map((v) => (
                <option key={v} value={v}>
                  {t(`series.payment_${v}`)}
                </option>
              ))}
            </select>
          </label>
          {series.payment_mode === 'package' ? (
            <label className="kv-field">
              <span>{t('series.package_choice')}</span>
              <select className="kv-input" value={series.package_account_id ?? ''} onChange={(e) => setSeries({ ...series, package_account_id: e.target.value })}>
                {packages.map((p) => (
                  <option key={p.account_id} value={p.account_id}>
                    {t('series.package_option', { name: p.name, n: p.available })}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {series.payment_mode === 'deposit_per_occurrence' ? (
            <div className="kv-stack">
              {authNotice ? <Alert tone="success" title={authNotice} /> : null}
              {authError ? <Alert tone="error" title={authError} /> : null}
              {consentedCard ? (
                <p className="kv-muted" data-testid="repeat-consented-card">
                  {t('series.payment_deposit_detail_no_amount', { brand: consentedCard.brand, last4: consentedCard.last4 })}
                </p>
              ) : null}
              {unconsentedCards.length > 0 ? (
                <div className="kv-stack" data-testid="repeat-authorize-saved-card">
                  <p className="kv-muted">{t('series.payment_authorize_saved_card_hint')}</p>
                  {unconsentedCards.length > 1 ? (
                    <label className="kv-field">
                      <span>{t('series.payment_authorize_saved_card_select')}</span>
                      <select className="kv-select" value={selectedCardId} onChange={(e) => setSelectedCardId(e.target.value)}>
                        {unconsentedCards.map((c) => (
                          <option key={c.card_id} value={c.card_id}>
                            {t('series.payment_authorize_saved_card_option', { brand: c.brand, last4: c.last4 })}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    <p>
                      <strong>
                        {t('series.payment_authorize_saved_card_option', {
                          brand: unconsentedCards[0]!.brand,
                          last4: unconsentedCards[0]!.last4,
                        })}
                      </strong>
                    </p>
                  )}
                  <div className="kv-row">
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy || authBusy}
                      onClick={() => void authorizeSavedCard()}
                      data-testid="repeat-authorize-card-btn"
                    >
                      {authBusy ? t('series.payment_authorize_saved_card_busy') : t('series.payment_authorize_saved_card_btn')}
                    </Button>
                  </div>
                </div>
              ) : (
                <label className="kv-row">
                  <input
                    type="checkbox"
                    checked={series.authorize_auto_charge === true}
                    onChange={(e) => setSeries({ ...series, authorize_auto_charge: e.target.checked })}
                  />
                  <span>{t('series.authorize_auto_charge')}</span>
                </label>
              )}
            </div>
          ) : null}
          <div className="kv-row">
            <Button type="button" variant="primary" onClick={() => void doRepeat()} disabled={busy} data-testid="repeat-confirm">
              {t('series.confirm_repeat')}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setMode('view')} disabled={busy}>
              {t('appointments.back')}
            </Button>
          </div>
        </div>
      ) : mode === 'reschedule' ? (
        <div className="kv-stack" data-testid="reschedule-panel">
          <h2>{t('appointments.reschedule_title')}</h2>
          <label className="kv-field">
            <span>{t('appointments.new_date_time')}</span>
            <input
              type="datetime-local"
              className="kv-input"
              value={newStart}
              onChange={(e) => setNewStart(e.target.value)}
            />
          </label>
          {scopeField}
          <div className="kv-row">
            <Button type="button" variant="primary" onClick={() => void (seriesRef ? doSeriesChange('reschedule') : doReschedule())} disabled={busy || !newStart}>
              {t('appointments.confirm_reschedule')}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setMode('view')} disabled={busy}>
              {t('appointments.back')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="kv-stack" data-testid="cancel-panel">
          <h2>{t('appointments.cancel_title')}</h2>
          <p className="kv-muted">{appt.policy_consequences?.text}</p>
          <label className="kv-field">
            <span>{t('appointments.reason_optional')}</span>
            <input
              type="text"
              className="kv-input"
              maxLength={200}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
            />
          </label>
          <label className="kv-row">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
            <span>{t('appointments.cancel_ack')}</span>
          </label>
          {scopeField}
          {feesWarning ? (
            <div className="kv-stack" data-testid="series-fees">
              <p role="alert" className="kv-danger">
                {feesWarning}
              </p>
              <label className="kv-row">
                <input type="checkbox" checked={feesAck} onChange={(e) => setFeesAck(e.target.checked)} />
                <span>{t('series.fees_ack')}</span>
              </label>
            </div>
          ) : null}
          <div className="kv-row">
            <Button
              type="button"
              variant="primary"
              onClick={() => void (seriesRef ? doSeriesChange('cancel') : doCancel())}
              disabled={busy || !ack || (feesWarning !== null && !feesAck)}
            >
              {t('appointments.confirm_cancel')}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setMode('view')} disabled={busy}>
              {t('appointments.back')}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
