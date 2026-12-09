import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { t } from '@koovela/i18n';
import { apiBaseFromHost } from '@koovela/sdk';
import {
  cancelMyAppointment,
  getMyAppointment,
  rescheduleMyAppointment,
  type Appointment,
} from '@koovela/sdk/appointments';
import { Button } from '@koovela/ui-web';

const fmtDateTime = (iso: string, timeZone: string) => new Date(iso).toLocaleString('pt-BR', { timeZone });

export function meta() {
  return [{ title: 'Detalhe do agendamento · Koovela' }];
}

/**
 * W11 · Detalhe do agendamento do consumidor, com subfluxos W14 (Remarcar) e W15 (Cancelar) (Spec 009).
 */
export default function AppointmentDetail() {
  const { appointment_id } = useParams();
  const navigate = useNavigate();
  const [appt, setAppt] = useState<Appointment | null>(null);
  const [mode, setMode] = useState<'view' | 'reschedule' | 'cancel'>('view');
  const [newStart, setNewStart] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [ack, setAck] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!appointment_id) return;
    const r = await getMyAppointment(appointment_id);
    if (r.status === 200) setAppt(r.data);
  }, [appointment_id]);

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
      {appt.branch?.address_full ? (
        <p data-testid="detail-address">{t('appointments.address_value', { address: appt.branch.address_full })}</p>
      ) : (
        <p className="kv-muted" data-testid="detail-address-hidden">
          {appt.branch?.neighborhood ?? t('appointments.address_after_confirm')}
        </p>
      )}
      <p className="kv-muted">{appt.policy_consequences?.text}</p>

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
          <div className="kv-row">
            <Button type="button" variant="primary" onClick={() => void doReschedule()} disabled={busy || !newStart}>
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
          <div className="kv-row">
            <Button type="button" variant="primary" onClick={() => void doCancel()} disabled={busy || !ack}>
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
