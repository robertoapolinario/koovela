import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import { listMyAppointments, type MyAppointmentItem } from '@koovela/sdk/appointments';
import { Button } from '@koovela/ui-web';
import { publicOriginFromLocation } from '../host.ts';

export function meta() {
  return [{ title: 'Meus agendamentos · Koovela' }];
}

const fmtDateTime = (iso: string, timeZone: string) => new Date(iso).toLocaleString('pt-BR', { timeZone });

const STATE_LABELS: Record<string, string> = {
  RASCUNHO: 'Rascunho',
  PENDENTE_PAGAMENTO: 'Pagamento pendente',
  CONFIRMADO: 'Confirmado',
  EM_ATENDIMENTO: 'Em atendimento',
  CONCLUIDO: 'Concluído',
  CANCELADO_USUARIO: 'Cancelado por você',
  CANCELADO_ESTABELECIMENTO: 'Cancelado pelo estabelecimento',
  NO_SHOW: 'Não compareceu',
  REAGENDADO: 'Reagendado',
  EXPIRADO: 'Expirado',
};

/**
 * W06 · Meus agendamentos (Spec 009; REQ-AGE-020/021):
 * alterna entre próximos e histórico sem expor PII entre estabelecimentos.
 */
export default function MyAppointments() {
  const [scope, setScope] = useState<'upcoming' | 'past'>('upcoming');
  const [items, setItems] = useState<MyAppointmentItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    void listMyAppointments({ scope, limit: 20 })
      .then((r) => {
        if (r.status === 200 && Array.isArray(r.data?.items)) setItems(r.data.items);
        else setItems([]);
      })
      .finally(() => setLoading(false));
  }, [scope]);

  return (
    <section className="kv-stack" data-screen-code="W06">
      <div className="kv-panel kv-stack">
        <h1>{t('appointments.my_appointments')}</h1>
        <div className="kv-row" role="tablist" aria-label={t('appointments.filter_aria')}>
          <Button
            type="button"
            role="tab"
            aria-selected={scope === 'upcoming'}
            variant={scope === 'upcoming' ? 'primary' : 'secondary'}
            onClick={() => setScope('upcoming')}
          >
            {t('appointments.scope_upcoming')}
          </Button>
          <Button
            type="button"
            role="tab"
            aria-selected={scope === 'past'}
            variant={scope === 'past' ? 'primary' : 'secondary'}
            onClick={() => setScope('past')}
          >
            {t('appointments.scope_past')}
          </Button>
        </div>

        {loading ? (
          <p className="kv-muted">{t('appointments.loading_appointments')}</p>
        ) : items.length === 0 ? (
          <p className="kv-muted" data-testid="empty-appointments">
            {t('appointments.empty_appointments_period')}
          </p>
        ) : (
          <ul className="kv-plain kv-stack" data-testid="appointments-list">
            {items.map((item) => (
              <li key={item.appointment_id} className="kv-device kv-stack" data-testid="appointment-card">
                <div className="kv-row">
                  <div>
                    <strong>{item.service_name}</strong> — {item.business_name} ({item.branch_name})
                    <p className="kv-muted">
                      {fmtDateTime(item.start_at, item.timezone)} · {item.professional_display_name} ·{' '}
                      {STATE_LABELS[item.state] ?? item.state}
                    </p>
                    {item.establishment_unavailable ? (
                      <p className="kv-danger">{t('appointments.establishment_unavailable')}</p>
                    ) : null}
                  </div>
                  <div className="kv-row">
                    <Link to={`/appointments/${item.appointment_id}`} className="kv-auth-link">
                      {t('appointments.view_details')}
                    </Link>
                    {item.allowed_actions.includes('book_again') ? (
                      <a
                        href={`${typeof window !== 'undefined' ? publicOriginFromLocation(window.location) : ''}/${item.business_slug}/agendar?kind=${item.item_kind}&item_id=${item.item_id}`}
                        className="kv-auth-link"
                      >
                        {t('appointments.book_again')}
                      </a>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
