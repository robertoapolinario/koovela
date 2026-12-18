import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import { listAffected, resolveAffectedAppointments } from '@koovela/sdk/appointments';
import { Button } from '@koovela/ui-web';

const fmtDate = (iso: string) => new Date(iso).toLocaleString('pt-BR');

export function meta() {
  return [{ title: 'Agendamentos afetados · Koovela' }];
}

/** Fila de agendamentos afetados por mudanças de escala, folga ou horário de filial (Spec 009; REQ-AGE-035). */
export default function AffectedQueue() {
  const [items, setItems] = useState<{ appointment_id: string; cause: string; start_at: string; professional_id: string; series_id?: string | undefined; sequence?: number | undefined }[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await listAffected();
    if (r.status === 200) setItems(r.data.items);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function resolveAction(appointment_id: string, action: 'keep' | 'cancel') {
    const r = await resolveAffectedAppointments(
      { items: [{ appointment_id, action, reason: action === 'cancel' ? 'Conflito de escala' : 'Mantido pela equipe' }] },
      { headers: { 'Idempotency-Key': crypto.randomUUID() } },
    );
    if (r.status === 200) {
      setStatusMsg(`Resolvidos: ${r.data.resolved.length}`);
      void load();
    }
  }

  return (
    <section className="kv-panel kv-stack" data-screen-code="P03-affected">
      <p>
        <Link to="/agenda" className="kv-auth-link">
          {t('appointments.back_to_agenda')}
        </Link>
      </p>
      <h1>{t('appointments.affected_title')}</h1>
      {statusMsg ? <p className="kv-muted">{statusMsg}</p> : null}
      {items.length === 0 ? (
        <p className="kv-muted">{t('appointments.affected_empty')}</p>
      ) : (
        <ul className="kv-plain kv-stack">
          {items.map((it) => (
            <li key={it.appointment_id} className="kv-device" data-testid="affected-item">
              <div className="kv-row">
                <span>
                  {t('appointments.affected_item_line', { time: fmtDate(it.start_at), cause: it.cause })}
                  {it.series_id && it.sequence ? <small data-testid="affected-series"> · {t('series.badge', { n: it.sequence })}</small> : null}
                </span>
                <div className="kv-row">
                  <Button type="button" variant="secondary" onClick={() => void resolveAction(it.appointment_id, 'keep')}>
                    {t('appointments.keep')}
                  </Button>
                  <Button type="button" variant="secondary" onClick={() => void resolveAction(it.appointment_id, 'cancel')}>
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
