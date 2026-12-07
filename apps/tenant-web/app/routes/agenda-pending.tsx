import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import {
  checkInAppointment,
  listPendingRecords,
  markAppointmentNoShow,
  staffCancelAppointment,
} from '@koovela/sdk/appointments';
import { Button } from '@koovela/ui-web';

const fmtDate = (iso: string) => new Date(iso).toLocaleString('pt-BR');

export function meta() {
  return [{ title: 'Pendentes de registro · Koovela' }];
}

/** Lista de atendimentos confirmados sem registro ao fim do dia (Spec 009; REQ-AGE-061). */
export default function PendingRecords() {
  const [items, setItems] = useState<{ appointment_id: string; local_date: string; start_at: string; service_name: string }[]>([]);

  const load = useCallback(async () => {
    const r = await listPendingRecords();
    if (r.status === 200) setItems(r.data.items);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="kv-panel kv-stack" data-screen-code="P03-pending">
      <p>
        <Link to="/agenda" className="kv-auth-link">
          {t('appointments.back_to_agenda')}
        </Link>
      </p>
      <h1>{t('appointments.pending_title')}</h1>
      {items.length === 0 ? (
        <p className="kv-muted">{t('appointments.pending_empty')}</p>
      ) : (
        <ul className="kv-plain kv-stack">
          {items.map((it) => (
            <li key={it.appointment_id} className="kv-device" data-testid="pending-item">
              <div className="kv-row">
                <span>
                  <strong>{it.service_name}</strong> · {fmtDate(it.start_at)}
                </span>
                <div className="kv-row">
                  <Button
                    type="button"
                    variant="primary"
                    onClick={() =>
                      void checkInAppointment(it.appointment_id, {}, { headers: { 'Idempotency-Key': crypto.randomUUID() } }).then(
                        () => void load(),
                      )
                    }
                  >
                    {t('appointments.register_attendance')}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() =>
                      void markAppointmentNoShow(
                        it.appointment_id,
                        { reason: 'Fechamento do dia' },
                        { headers: { 'Idempotency-Key': crypto.randomUUID() } },
                      ).then(() => void load())
                    }
                  >
                    {t('appointments.no_show_short')}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() =>
                      void staffCancelAppointment(
                        it.appointment_id,
                        { reason: 'Encerrado sem atendimento' },
                        { headers: { 'Idempotency-Key': crypto.randomUUID() } },
                      ).then(() => void load())
                    }
                  >
                    {t('appointments.cancel')}
                  </Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
