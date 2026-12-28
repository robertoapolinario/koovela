import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { listMyCareNotes, type CareNoteView } from '@koovela/sdk/care-notes';
import { Alert } from '@koovela/ui-web';
import { CareNoteCard } from './CareNoteCard.tsx';

/** Anotações de um atendimento concluído, dentro do detalhe (Figma W06 211:2012; spec 020 US4). */
export function AppointmentCareNotes({ appointmentId, businessId }: { readonly appointmentId: string; readonly businessId?: string | undefined }) {
  const [notes, setNotes] = useState<readonly CareNoteView[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void listMyCareNotes(businessId ? { business_id: businessId } : undefined)
      .catch(() => undefined)
      .then((r) => {
        if (!active) return;
        setFailed(r?.status !== 200);
        if (r?.status === 200) setNotes(r.data.items.filter((n) => n.appointment_id === appointmentId));
      });
    return () => {
      active = false;
    };
  }, [appointmentId, businessId]);
  if (failed) return <Alert tone="error" title={t('care_notes.consumer_error')} />;
  if (notes.length === 0) return null;
  return (
    <div className="kv-stack" data-testid="w06-care-notes">
      {notes.map((n) => (
        <CareNoteCard key={n.note_id} note={n} />
      ))}
      <p className="kv-muted">{t('care_notes.card_privacy')}</p>
    </div>
  );
}
