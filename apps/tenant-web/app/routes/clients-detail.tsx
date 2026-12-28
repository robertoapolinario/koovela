import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { getConsumerCareConsentStatus, getConsumerRecord, listConsumerCareNotes, type CareNoteView, type ConsumerRecordAppointment, type ConsumerRecordView } from '@koovela/sdk/care-notes';
import { loadItemNames, loadProfessionalNames } from '@koovela/sdk/names';
import { Alert, EmptyScreen, EmptyState, Skeleton, StatusBadge, type AppointmentStatus } from '@koovela/ui-web';
import { problemDetail, useCurrentBusiness } from '../business.ts';
import { CareAlertBanner } from '../components/CareAlertBanner.tsx';
import { formatCents, formatDay } from '../components/records/format.ts';
import { PreferencesForm } from '../components/records/PreferencesForm.tsx';
import { useNames } from '../components/reviews/use-team-reviews.ts';

export const meta = () => [{ title: `${t('records.title')} · Koovela` }];

const TABS = ['history', 'notes'] as const;
const STATUS: Readonly<Record<string, AppointmentStatus>> = {
  CONFIRMADO: 'confirmed',
  PENDENTE_PAGAMENTO: 'pending',
  EM_ATENDIMENTO: 'in_service',
  CONCLUIDO: 'completed',
  CANCELADO_USUARIO: 'cancelled',
  CANCELADO_ESTABELECIMENTO: 'cancelled',
  EXPIRADO: 'cancelled',
  NO_SHOW: 'no_show',
};

/** P09 · Ficha do cliente (spec 020 US5, REQ-ANO-040 a 042; Figma 214:11063). Pontos aguardam a 015. */
export default function ClientDetailRoute() {
  return useFlag('engagement.care_notes') ? <ClientRecord /> : <EmptyScreen code="P09" title={t('records.title')} />;
}

function ClientRecord() {
  const { consumer_id: consumerId = '' } = useParams();
  const { business } = useCurrentBusiness();
  const businessId = business?.business_id;
  const [record, setRecord] = useState<ConsumerRecordView>();
  const [error, setError] = useState<string>();
  const [tab, setTab] = useState<(typeof TABS)[number]>('history');

  const load = useCallback(async () => {
    if (!businessId) return;
    setError(undefined);
    const r = await getConsumerRecord(consumerId, { business_id: businessId }).catch(() => undefined);
    if (r?.status === 200) setRecord(r.data);
    else setError(problemDetail(r?.data, t('records.record_error')));
  }, [consumerId, businessId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <Alert tone="error" title={error} />;
  if (!record) return <Skeleton shape="card" />;
  const { summary } = record;
  const name = record.preferred_name ?? record.display_name ?? t('records.no_name');
  const stats = [
    ['last_visit', formatDay(summary.last_visit_at)],
    ['visits', summary.visits_12m],
    ...(summary.spend_12m_cents === null ? [] : [['spend', formatCents(summary.spend_12m_cents)] as const]),
    ['no_shows', summary.no_shows_12m],
    ['series', summary.active_series],
    ['packages', summary.package_balances],
    ['reviews', summary.reviews_count],
  ] as const;
  return (
    <section data-screen-code="P09" className="kv-stack">
      <div className="kv-split">
        <div>
          <h1>{name}</h1>
          <p className="kv-muted">{[record.phone ?? record.phone_masked, record.email, ...record.tags].filter(Boolean).join(' · ')}</p>
        </div>
        <Link className="kv-button" data-variant="secondary" to={`/clients/consent?${new URLSearchParams({ consumer_id: consumerId, consumer_name: name }).toString()}`}>
          {t('records.consent_link')}
        </Link>
      </div>
      <CareAlertBanner consumerId={consumerId} businessId={record.business_id} manage showDate />
      <NotesAllowed consumerId={consumerId} businessId={record.business_id} />
      <dl className="kv-stat-grid" aria-label={t('records.summary_title')}>
        {stats.map(([key, value]) => (
          <div key={key} className="kv-stat">
            <dt>{t(`records.stat_${key}`)}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="kv-records-columns">
        <div>
          <div className="kv-tabs" role="tablist" aria-label={t('records.tabs_label')}>
            {TABS.map((id) => (
              <button key={id} type="button" role="tab" id={`p09-tab-${id}`} aria-controls="p09-panel" aria-selected={tab === id} className={tab === id ? 'kv-tab kv-tab-active' : 'kv-tab'} onClick={() => setTab(id)}>
                {t(`records.tab_${id}`)}
              </button>
            ))}
          </div>
          <div role="tabpanel" id="p09-panel" aria-labelledby={`p09-tab-${tab}`}>
            {tab === 'history' ? <History items={record.history} /> : <Notes consumerId={consumerId} businessId={record.business_id} />}
          </div>
        </div>
        <PreferencesForm record={record} onSaved={setRecord} />
      </div>
    </section>
  );
}

/** Etiqueta "Anotações permitidas", só com a permissão em vigor. */
function NotesAllowed({ consumerId, businessId }: { readonly consumerId: string; readonly businessId: string }) {
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    let active = true;
    void getConsumerCareConsentStatus({ consumer_id: consumerId, business_id: businessId })
      .catch(() => undefined)
      .then((r) => {
        if (active) setAllowed(r?.status === 200 && r.data.state === 'granted');
      });
    return () => {
      active = false;
    };
  }, [consumerId, businessId]);
  if (!allowed) return null;
  return (
    <div>
      <span className="kv-status" data-status="confirmed" data-testid="p09-notes-allowed">
        {t('records.notes_allowed')}
      </span>
    </div>
  );
}

function History({ items }: { readonly items: readonly ConsumerRecordAppointment[] }) {
  const itemNames = useNames(loadItemNames);
  const people = useNames(loadProfessionalNames);
  if (items.length === 0) return <EmptyState title={t('records.history_empty')} />;
  return (
    <div className="kv-table-wrap">
      <table className="kv-table" aria-label={t('records.tab_history')}>
        <thead>
          <tr>
            <th scope="col">{t('records.col_date')}</th>
            <th scope="col">{t('records.col_service')}</th>
            <th scope="col">{t('records.col_professional')}</th>
            <th scope="col">{t('records.col_state')}</th>
            <th scope="col" className="kv-num">{t('records.col_paid')}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((a) => {
            const status = STATUS[a.state];
            return (
              <tr key={a.appointment_id}>
                <td>{formatDay(a.start_at, a.timezone)}</td>
                <td>{itemNames[a.item_id] ?? '—'}</td>
                <td>{(a.professional_id && people[a.professional_id]) ?? '—'}</td>
                <td>{status ? <StatusBadge status={status} /> : t('records.state_other')}</td>
                <td className="kv-num">{formatCents(a.paid_cents)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Leitura auditada: só busca quando a aba é aberta. Quem não pode ler recebe a recusa da API. */
function Notes({ consumerId, businessId }: { readonly consumerId: string; readonly businessId: string }) {
  const people = useNames(loadProfessionalNames);
  const [notes, setNotes] = useState<readonly CareNoteView[]>();
  const [denied, setDenied] = useState<string>();
  useEffect(() => {
    let active = true;
    void listConsumerCareNotes(consumerId, { business_id: businessId })
      .catch(() => undefined)
      .then((r) => {
        if (!active) return;
        if (r?.status === 200) setNotes(r.data.items);
        else setDenied(r?.status === 403 ? t('records.notes_denied') : t('care_notes.consumer_error'));
      });
    return () => {
      active = false;
    };
  }, [consumerId, businessId]);
  if (denied) return <Alert tone="info" title={denied} />;
  if (!notes) return <Skeleton shape="card" />;
  if (notes.length === 0) return <EmptyState title={t('records.notes_empty')} />;
  return (
    <div className="kv-stack">
      <Alert tone="info" title={t('records.notes_sensitive')} />
      <ul className="kv-plain kv-stack">
        {notes.map((n) => (
          <li key={n.note_id} className="kv-panel kv-stack">
            <span className="kv-muted">{[formatDay(n.saved_at), people[n.author_professional_id]].filter(Boolean).join(' · ')}</span>
            <p>{n.body}</p>
            {n.addenda.map((a) => (
              <p key={a.addendum_id} className="kv-muted">
                {t('records.addendum', { date: formatDay(a.created_at), body: a.body })}
              </p>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}
