import { useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { CareNotePanel } from '../../components/care-note/CareNotePanel.tsx';

/**
 * KD2 · Anotação do atendimento no painel do colaborador (spec 020 US2, T020; REQ-ANO-011..014).
 */
export default function ProCareNoteWeb() {
  const [params] = useSearchParams();
  const appointmentId = params.get('appointment_id') ?? '';
  const consumerId = params.get('consumer_id') ?? '';

  return (
    <section className="kv-stack" data-testid="screen-KD2">
      <header className="kv-stack">
        <h1>{t('care_notes.title')}</h1>
        <p className="kv-muted">{t('care_notes.subtitle')}</p>
      </header>
      <CareNotePanel
        appointmentId={appointmentId}
        consumerId={consumerId}
        consumerName={params.get('consumer_name') ?? t('appointments.client_fallback')}
        businessId={params.get('business_id') ?? undefined}
      />
    </section>
  );
}
