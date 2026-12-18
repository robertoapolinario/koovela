import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { createSeriesByStaff, type SeriesInput } from '@koovela/sdk/series';
import { Alert, Button } from '@koovela/ui-web';
import { problemDetail } from '../business.ts';

const FREQUENCIES: readonly SeriesInput['frequency'][] = ['weekly', 'every_2_weeks', 'every_3_weeks', 'every_4_weeks', 'monthly_by_weekday_position'];
const ENDS: readonly SeriesInput['ends'][] = ['after_n', 'on_date', 'never'];
const APPOINTMENT_PARAM = 'appointment_id';

export function meta() {
  return [{ title: `${t('series.new_title')} · Koovela` }];
}

/**
 * P06 › Nova série (Spec 013, T016): a equipe transforma um agendamento confirmado em série. O pagamento
 * fica "no local" nesta tela: sinal automático pede a autorização do próprio consumidor (REQ-SER-003) e
 * pacote entra com o livro de saldos da 012 (US8).
 */
export default function SeriesNew() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [appointmentId, setAppointmentId] = useState(params.get(APPOINTMENT_PARAM) ?? '');
  const [rule, setRule] = useState<SeriesInput>({ frequency: 'weekly', ends: 'after_n', after_n: 10, payment_mode: 'on_site' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const r = await createSeriesByStaff({ ...rule, appointment_id: appointmentId.trim() });
      if (r.status === 201) void navigate('/agenda');
      else setError(problemDetail(r.data, t('series.new_title')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="kv-panel kv-stack" data-screen-code="P06-new">
      <p>
        <Link to="/agenda" className="kv-auth-link">
          {t('appointments.back_to_agenda')}
        </Link>
      </p>
      <h1>{t('series.new_title')}</h1>
      {error ? <Alert tone="error" title={error} /> : null}
      <label className="kv-field">
        <span>{t('series.appointment_id')}</span>
        <input className="kv-input" value={appointmentId} onChange={(e) => setAppointmentId(e.target.value)} />
      </label>
      <label className="kv-field">
        <span>{t('series.frequency')}</span>
        <select className="kv-select" value={rule.frequency} onChange={(e) => setRule({ ...rule, frequency: e.target.value as SeriesInput['frequency'] })}>
          {FREQUENCIES.map((f) => (
            <option key={f} value={f}>
              {t(`series.frequency_${f}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="kv-field">
        <span>{t('series.ends')}</span>
        <select className="kv-select" value={rule.ends} onChange={(e) => setRule({ ...rule, ends: e.target.value as SeriesInput['ends'] })}>
          {ENDS.map((v) => (
            <option key={v} value={v}>
              {t(`series.ends_${v}`)}
            </option>
          ))}
        </select>
      </label>
      {rule.ends === 'after_n' ? (
        <label className="kv-field">
          <span>{t('series.after_n')}</span>
          <input
            type="number"
            className="kv-input"
            min={2}
            max={52}
            value={rule.after_n ?? 10}
            onChange={(e) => setRule({ ...rule, after_n: Number(e.target.value) })}
          />
        </label>
      ) : null}
      {rule.ends === 'on_date' ? (
        <label className="kv-field">
          <span>{t('series.on_date')}</span>
          <input type="date" className="kv-input" value={rule.on_date ?? ''} onChange={(e) => setRule({ ...rule, on_date: e.target.value })} />
        </label>
      ) : null}
      <p className="kv-muted">
        {t('series.payment')}: {t('series.payment_on_site')}
      </p>
      <div className="kv-row">
        <Button type="button" variant="primary" disabled={busy || appointmentId.trim() === ''} onClick={() => void submit()} data-testid="series-new-submit">
          {t('series.confirm_repeat')}
        </Button>
      </div>
    </section>
  );
}
