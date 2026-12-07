import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import {
  checkInAppointment,
  checkOutAppointment,
  getMyAgenda,
  type StaffAppointmentDetail,
} from '@koovela/sdk/appointments';
import { Button } from '@koovela/ui-web';

const fmtDate = (iso: string, timeZone?: string) => new Date(iso).toLocaleString('pt-BR', timeZone ? { timeZone } : undefined);

export function meta() {
  return [{ title: 'Minha agenda · Profissional · Koovela' }];
}

/** KD1 · Agenda enxuta do colaborador (até 7 dias) e KD2 detalhe com check-in/out em /pro (Spec 009). */
export default function ProWebAgenda() {
  const [items, setItems] = useState<StaffAppointmentDetail[]>([]);
  const [selected, setSelected] = useState<StaffAppointmentDetail | null>(null);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await getMyAgenda({ days: 7 });
    if (r.status === 200 && Array.isArray(r.data?.items)) {
      setItems(r.data.items);
      setSyncedAt(r.data.synced_at);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="kv-panel kv-stack" data-screen-code={selected ? 'KD2' : 'KD1'}>
      <h1>{t('appointments.my_pro_agenda')}</h1>
      {syncedAt ? <p className="kv-muted">{t('appointments.synced_at', { time: fmtDate(syncedAt) })}</p> : null}
      {items.length === 0 ? (
        <p className="kv-muted">{t('appointments.empty_pro_agenda')}</p>
      ) : (
        <ul className="kv-plain kv-stack">
          {items.map((it) => (
            <li key={it.appointment_id} className="kv-device">
              <div className="kv-row">
                <div>
                  <strong>{it.service_name}</strong> · {it.consumer_display_name ?? t('appointments.client_fallback')}
                  <p className="kv-muted">
                    {fmtDate(it.start_at, it.timezone)} · {it.state}
                  </p>
                </div>
                <div className="kv-row">
                  <Button type="button" variant="secondary" onClick={() => setSelected(it)}>
                    {t('appointments.view_details')}
                  </Button>
                  {it.state === 'CONFIRMADO' ? (
                    <Button
                      type="button"
                      variant="primary"
                      onClick={() =>
                        void checkInAppointment(it.appointment_id, {}, { headers: { 'Idempotency-Key': crypto.randomUUID() } }).then(
                          () => void load(),
                        )
                      }
                    >
                      {t('appointments.check_in')}
                    </Button>
                  ) : null}
                  {it.state === 'EM_ATENDIMENTO' ? (
                    <Button
                      type="button"
                      variant="primary"
                      onClick={() =>
                        void checkOutAppointment(it.appointment_id, {}, { headers: { 'Idempotency-Key': crypto.randomUUID() } }).then(
                          () => void load(),
                        )
                      }
                    >
                      {t('appointments.check_out_short')}
                    </Button>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {selected ? (
        <div className="kv-panel kv-stack" data-testid="kd2-detail">
          <h2>{t('appointments.kd2_title', { service: selected.service_name })}</h2>
          <p>{selected.note ?? t('appointments.no_notes')}</p>
          <Button type="button" variant="secondary" onClick={() => setSelected(null)}>
            {t('appointments.close')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
