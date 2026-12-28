import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { evaluateFlagsForClient } from '@koovela/sdk/backoffice';
import {
  changeAppointmentProfessional,
  checkInAppointment,
  checkOutAppointment,
  correctAppointmentNoShow,
  getAgenda,
  getAppointmentHistory,
  getStreamAgendaUrl,
  markAppointmentNoShow,
  staffCancelAppointment,
  staffRescheduleAppointment,
  type AppointmentHistoryResponseTransitionsItem,
  type StaffAppointmentDetail,
  type TenantAgendaResponse,
} from '@koovela/sdk/appointments';
import { Button } from '@koovela/ui-web';
import { CareAlertBanner } from '../components/CareAlertBanner.tsx';
import { problemDetail, useCurrentBusiness } from '../business.ts';
import { localDateIso } from '../lib/local-date.ts';
import { loadBranchSeriesMarks, SeriesScopeDialog, type SeriesMark, type SeriesRef } from '../components/scheduling/SeriesScopeDialog.tsx';

export function meta() {
  return [{ title: 'Agenda · Painel · Koovela' }];
}

const fmtDate = (iso: string, timeZone?: string) => new Date(iso).toLocaleString('pt-BR', timeZone ? { timeZone } : undefined);
/** Marca "série n/N" (REQ-SER-051); sem fim por quantidade, só a vez. */
const seriesBadge = (m: SeriesMark) => (m.occurrenceCount ? t('series.badge_of', { n: m.sequence, total: m.occurrenceCount }) : t('series.badge', { n: m.sequence }));

const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents ?? 0) / 100);

/**
 * P03 · Agenda da filial (dia/semana, atualizações SSE em <= 5 s) + P04 (detalhe, nota sigilosa, ações e histórico) (Spec 009).
 */
export default function TenantAgenda() {
  const careNotesOn = useFlag('engagement.care_notes');
  const { branches } = useCurrentBusiness();
  const [branchId, setBranchId] = useState('');
  const [view, setView] = useState<'day' | 'week'>('day');
  const [dateIso, setDateIso] = useState(() => localDateIso(new Date(), branches[0]?.timezone || 'America/Sao_Paulo'));
  const [proFilter, setProFilter] = useState('');
  const [agenda, setAgenda] = useState<TenantAgendaResponse | null>(null);
  const [waitlistOn, setWaitlistOn] = useState(false);
  useEffect(() => {
    void evaluateFlagsForClient()
      .then((r) => setWaitlistOn(r.status === 200 && r.data.flags?.['scheduling.waitlist'] === true))
      .catch(() => undefined);
  }, []);
  const [selected, setSelected] = useState<StaffAppointmentDetail | null>(null);
  const [seriesRef, setSeriesRef] = useState<SeriesRef | null>(null);
  const [seriesMarks, setSeriesMarks] = useState<ReadonlyMap<string, SeriesMark>>(new Map());
  const [seriesAction, setSeriesAction] = useState<'reschedule' | 'cancel' | null>(null);
  const [history, setHistory] = useState<AppointmentHistoryResponseTransitionsItem[]>([]);
  const [checkoutAmount, setCheckoutAmount] = useState('');
  const [actionReason, setActionReason] = useState('');
  const [newStart, setNewStart] = useState('');
  const [newProId, setNewProId] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!branchId && branches[0]?.branch_id) {
      setBranchId(branches[0].branch_id);
    }
  }, [branches, branchId]);

  const loadAgenda = useCallback(async () => {
    if (!branchId) return;
    const r = await getAgenda({
      branch_id: branchId,
      view,
      date: dateIso,
      ...(proFilter ? { professional_id: proFilter } : {}),
    });
    if (r.status === 200) {
      setAgenda(r.data);
      setSelected((prev) =>
        prev ? (r.data.appointments.find((a) => a.appointment_id === prev.appointment_id) ?? null) : null,
      );
    }
  }, [branchId, view, dateIso, proFilter]);

  useEffect(() => {
    void loadAgenda();
  }, [loadAgenda]);

  useEffect(() => {
    if (!branchId || typeof EventSource === 'undefined') return;
    const src = new EventSource(getStreamAgendaUrl({ branch_id: branchId }), { withCredentials: true });
    src.addEventListener('agenda_changed', () => {
      void loadAgenda();
    });
    return () => src.close();
  }, [branchId, loadAgenda]);

  async function selectAppt(item: StaffAppointmentDetail) {
    setSelected(item);
    setCheckoutAmount(item.price ? String(Number(item.price.amount_cents) / 100) : '');
    setMsg(null);
    const h = await getAppointmentHistory(item.appointment_id);
    setHistory(h.status === 200 ? h.data.transitions : []);
  }

  async function doCheckIn(id: string) {
    setMsg(null);
    const r = await checkInAppointment(id, {}, { headers: { 'Idempotency-Key': crypto.randomUUID() } });
    if (r.status === 200) void loadAgenda();
    else setMsg(problemDetail(r.data, 'Não foi possível realizar o check-in.'));
  }

  async function doCheckOut(id: string) {
    setMsg(null);
    const parsedCents = Math.round(Number(checkoutAmount.replace(',', '.')) * 100);
    const payload =
      Number.isFinite(parsedCents) && checkoutAmount.trim() !== ''
        ? { final_amount: { amount_cents: parsedCents, currency: 'BRL' as const } }
        : {};
    const r = await checkOutAppointment(id, payload, { headers: { 'Idempotency-Key': crypto.randomUUID() } });
    if (r.status === 200) void loadAgenda();
    else setMsg(problemDetail(r.data, 'Não foi possível concluir o atendimento.'));
  }

  // A agenda recarrega e troca o objeto do agendamento selecionado; o alcance só recomeça quando muda o agendamento.
  const selectedId = selected?.appointment_id ?? null;
  useEffect(() => {
    if (!branchId) return;
    void loadBranchSeriesMarks(branchId).then(setSeriesMarks);
  }, [branchId, agenda]);

  useEffect(() => {
    setSeriesAction(null);
  }, [selectedId]);

  useEffect(() => {
    setSeriesRef(selectedId ? (seriesMarks.get(selectedId) ?? null) : null);
  }, [selectedId, seriesMarks]);

  async function doNoShow(id: string) {
    setMsg(null);
    const r = await markAppointmentNoShow(
      id,
      { reason: actionReason.trim() || null },
      { headers: { 'Idempotency-Key': crypto.randomUUID() } },
    );
    if (r.status === 200) void loadAgenda();
    else setMsg(problemDetail(r.data, 'Não foi possível marcar não comparecimento.'));
  }

  async function doCorrectNoShow(id: string) {
    setMsg(null);
    const r = await correctAppointmentNoShow(
      id,
      { target_state: 'CONFIRMADO', reason: actionReason.trim() || 'Correção da recepção' },
      { headers: { 'Idempotency-Key': crypto.randomUUID() } },
    );
    if (r.status === 200) void loadAgenda();
    else setMsg(problemDetail(r.data, 'Prazo de correção expirado ou inválido.'));
  }

  async function doCancel(id: string) {
    setMsg(null);
    // Vez de série: o alcance é escolhido antes (Spec 013, REQ-SER-030).
    if (seriesRef) {
      setSeriesAction('cancel');
      return;
    }
    const r = await staffCancelAppointment(
      id,
      { reason: actionReason.trim() || 'Cancelamento pelo estabelecimento' },
      { headers: { 'Idempotency-Key': crypto.randomUUID() } },
    );
    if (r.status === 200) void loadAgenda();
    else setMsg(problemDetail(r.data, 'Informe o motivo para cancelar.'));
  }

  async function doReschedule(id: string) {
    if (!newStart) return;
    setMsg(null);
    if (seriesRef) {
      setSeriesAction('reschedule');
      return;
    }
    const r = await staffRescheduleAppointment(
      id,
      { start: new Date(newStart).toISOString(), reason: actionReason.trim() || null },
      { headers: { 'Idempotency-Key': crypto.randomUUID() } },
    );
    if (r.status === 200) {
      setSelected(null);
      void loadAgenda();
    } else setMsg(problemDetail(r.data, 'Falha ao remarcar.'));
  }

  async function doChangePro(id: string) {
    if (!newProId) return;
    setMsg(null);
    const r = await changeAppointmentProfessional(
      id,
      { professional_id: newProId, reason: actionReason.trim() || null },
      { headers: { 'Idempotency-Key': crypto.randomUUID() } },
    );
    if (r.status === 200) void loadAgenda();
    else setMsg(problemDetail(r.data, 'Não foi possível trocar o profissional.'));
  }

  return (
    <section className="kv-stack" data-screen-code={selected ? 'P04' : 'P03'}>
      <div className="kv-panel kv-stack">
        <div className="kv-row">
          <h1>{t('appointments.agenda_title')}</h1>
          <div className="kv-row">
            <Link to="/agenda/new" className="kv-auth-link">
              {t('appointments.new_manual_link')}
            </Link>
            <Link to="/agenda/affected" className="kv-auth-link">
              {t('appointments.affected_link')}
            </Link>
            <Link to="/agenda/pending" className="kv-auth-link">
              {t('appointments.pending_link')}
            </Link>
            <Link to="/series" className="kv-auth-link" data-testid="agenda-series-link">
              {t('series.manage_link')}
            </Link>
            {waitlistOn ? (
              <Link to="/waitlist" className="kv-auth-link" data-testid="agenda-waitlist-link">
                {t('waitlist.title')}
              </Link>
            ) : null}
          </div>
        </div>

        <div className="kv-row">
          <label className="kv-field">
            <span>{t('appointments.branch')}</span>
            <select className="kv-select" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {branches.map((b) => (
                <option key={b.branch_id} value={b.branch_id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <label className="kv-field">
            <span>{t('appointments.view')}</span>
            <select className="kv-select" value={view} onChange={(e) => setView(e.target.value as 'day' | 'week')}>
              <option value="day">{t('appointments.view_day')}</option>
              <option value="week">{t('appointments.view_week')}</option>
            </select>
          </label>
          <label className="kv-field">
            <span>{t('appointments.date_label')}</span>
            <input type="date" className="kv-input" value={dateIso} onChange={(e) => setDateIso(e.target.value)} />
          </label>
          {agenda ? (
            <label className="kv-field">
              <span>{t('appointments.professional_label')}</span>
              <select className="kv-select" value={proFilter} onChange={(e) => setProFilter(e.target.value)}>
                <option value="">{t('appointments.all_pros')}</option>
                {agenda.professionals.map((p) => (
                  <option key={p.professional_id} value={p.professional_id}>
                    {p.display_name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>

        {msg ? (
          <p role="alert" className="kv-danger">
            {msg}
          </p>
        ) : null}

        {agenda ? (
          <div className="kv-stack" data-testid="agenda-list">
            <h2>{t('appointments.appointments_count', { count: agenda.appointments.length })}</h2>
            {agenda.appointments.length === 0 ? (
              <p className="kv-muted">{t('appointments.empty_agenda_period')}</p>
            ) : (
              <ul className="kv-plain kv-stack">
                {agenda.appointments.map((a) => (
                  <li key={a.appointment_id} className="kv-device" data-testid="agenda-item">
                    <div className="kv-row">
                      <div>
                        <strong>{a.service_name}</strong> · {a.consumer_display_name ?? t('appointments.client_fallback')} ·{' '}
                        {a.professional.display_name}
                        <p className="kv-muted">
                          {fmtDate(a.start_at, agenda.timezone)} · {a.state}
                        </p>
                        {seriesMarks.get(a.appointment_id) ? (
                          <p className="kv-muted" data-testid="agenda-series-badge">
                            {seriesBadge(seriesMarks.get(a.appointment_id)!)}
                          </p>
                        ) : null}
                      </div>
                      <Button type="button" variant="secondary" onClick={() => void selectAppt(a)}>
                        {t('appointments.manage')}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
      </div>

      {selected ? (
        <div className="kv-panel kv-stack" data-testid="p04-detail" data-screen-code="P04">
          <div className="kv-row">
            <h2>{t('appointments.detail_p04')}</h2>
            <Button type="button" variant="secondary" onClick={() => setSelected(null)}>
              {t('appointments.close')}
            </Button>
          </div>
          <p>
            <strong>{selected.service_name}</strong> · {selected.consumer_display_name ?? selected.consumer_id} ·{' '}
            <strong>{selected.state}</strong>
          </p>
          {selected.price ? <p>{t('appointments.frozen_price', { price: brl(selected.price.amount_cents) })}</p> : null}
          {selected.note ? <p data-testid="staff-note">{t('appointments.note_staff', { note: selected.note })}</p> : null}
          {careNotesOn && selected.consumer_id ? (
            <>
              <CareAlertBanner consumerId={selected.consumer_id} businessId={selected.business_id} flagOnly />
              <Link className="kv-button" data-variant="secondary" to={`/clients/${selected.consumer_id}`} data-testid="p03-open-record">
                {t('records.open')}
              </Link>
            </>
          ) : null}

          <label className="kv-field">
            <span>{t('appointments.reason_justification')}</span>
            <input
              type="text"
              className="kv-input"
              maxLength={300}
              value={actionReason}
              onChange={(e) => setActionReason(e.target.value)}
            />
          </label>

          <div className="kv-row">
            {selected.state === 'CONFIRMADO' ? (
              <>
                <Button type="button" variant="primary" onClick={() => void doCheckIn(selected.appointment_id)}>
                  {t('appointments.check_in')}
                </Button>
                <Button type="button" variant="secondary" onClick={() => void doNoShow(selected.appointment_id)}>
                  {t('appointments.no_show')}
                </Button>
                <Button type="button" variant="secondary" onClick={() => void doCancel(selected.appointment_id)}>
                  {t('appointments.cancel')}
                </Button>
                {seriesRef ? null : (
                  <Link
                    to={`/series/new?appointment_id=${selected.appointment_id}${selected.consumer_id ? `&consumer_id=${selected.consumer_id}` : ''}`}
                    className="kv-auth-link"
                    data-testid="agenda-repeat"
                  >
                    {t('series.repeat')}
                  </Link>
                )}
              </>
            ) : null}

            {selected.state === 'EM_ATENDIMENTO' ? (
              <div className="kv-row">
                <label className="kv-field">
                  <span>{t('appointments.final_amount_brl')}</span>
                  <input
                    type="text"
                    className="kv-input"
                    value={checkoutAmount}
                    onChange={(e) => setCheckoutAmount(e.target.value)}
                  />
                </label>
                <Button type="button" variant="primary" onClick={() => void doCheckOut(selected.appointment_id)}>
                  {t('appointments.check_out_btn')}
                </Button>
              </div>
            ) : null}

            {selected.state === 'NO_SHOW' ? (
              <Button type="button" variant="primary" onClick={() => void doCorrectNoShow(selected.appointment_id)}>
                {t('appointments.correct_no_show')}
              </Button>
            ) : null}
          </div>

          {selected.state === 'CONFIRMADO' && agenda ? (
            <div className="kv-row">
              <label className="kv-field">
                <span>{t('appointments.new_time')}</span>
                <input
                  type="datetime-local"
                  className="kv-input"
                  value={newStart}
                  onChange={(e) => setNewStart(e.target.value)}
                />
              </label>
              <Button type="button" variant="secondary" onClick={() => void doReschedule(selected.appointment_id)}>
                {t('appointments.reschedule')}
              </Button>
              {seriesRef && seriesAction ? (
                <SeriesScopeDialog
                  seriesRef={seriesRef}
                  action={seriesAction}
                  start={newStart}
                  onClose={() => setSeriesAction(null)}
                  onDone={() => {
                    setSeriesAction(null);
                    setSelected(null);
                    void loadAgenda();
                  }}
                />
              ) : null}
              <label className="kv-field">
                <span>{t('appointments.change_pro')}</span>
                <select className="kv-select" value={newProId} onChange={(e) => setNewProId(e.target.value)}>
                  <option value="">{t('appointments.select_placeholder')}</option>
                  {agenda.professionals.map((p) => (
                    <option key={p.professional_id} value={p.professional_id}>
                      {p.display_name}
                    </option>
                  ))}
                </select>
              </label>
              <Button type="button" variant="secondary" onClick={() => void doChangePro(selected.appointment_id)}>
                {t('appointments.reassign_pro')}
              </Button>
            </div>
          ) : null}

          {history.length > 0 ? (
            <section className="kv-stack">
              <h3>{t('appointments.history_title')}</h3>
              <ul className="kv-plain">
                {history.map((h) => (
                  <li key={h.transition_id} className="kv-muted">
                    {fmtDate(h.occurred_at)} · {h.from_state ?? t('appointments.history_start')} → {h.to_state}{' '}
                    {h.reason ? `(${h.reason})` : ''}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
