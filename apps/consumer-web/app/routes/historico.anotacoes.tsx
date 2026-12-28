import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { listMyCareNotes, type CareNoteView } from '@koovela/sdk/care-notes';
import { Alert, EmptyScreen, EmptyState } from '@koovela/ui-web';
import { CareNoteCard } from '../components/CareNoteCard.tsx';

export const meta = () => [{ title: `${t('care_notes.consumer_title')} · Koovela` }];

/**
 * W06 · Anotações no histórico do consumidor na web (spec 020 US2, T020). Aberta em "Ver anotações" da W32,
 * mostra só as do negócio escolhido.
 */
export default function ConsumerCareNotesWeb() {
  return useFlag('engagement.care_notes') ? <CareNotes /> : <EmptyScreen code="W06" title={t('care_notes.consumer_title')} />;
}

function CareNotes() {
  const businessId = useSearchParams()[0].get('business_id');
  const [items, setItems] = useState<readonly CareNoteView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void listMyCareNotes(businessId ? { business_id: businessId } : undefined)
      .then((res) => {
        if (res.status === 200) setItems(res.data.items);
        else setError(t('care_notes.consumer_error'));
      })
      .catch(() => setError(t('care_notes.consumer_error')))
      .finally(() => setLoading(false));
  }, [businessId]);

  return (
    <section className="kv-stack" data-testid="screen-W06-care-notes">
      <header className="kv-stack">
        <h1>{t('care_notes.consumer_title')}</h1>
        <p className="kv-muted">{t('care_notes.warning_not_medical_record')}</p>
      </header>
      {error ? <Alert tone="error" title={error} /> : null}
      {loading ? <p className="kv-muted">{t('care_notes.loading')}</p> : null}
      {!loading && !error && items.length === 0 ? (
        <EmptyState title={t('care_notes.consumer_empty')}>{t('care_notes.warning_not_medical_record')}</EmptyState>
      ) : null}
      {items.map((note) => (
        <CareNoteCard key={note.note_id} note={note} />
      ))}
      {items.length > 0 ? <p className="kv-muted">{t('care_notes.card_privacy')}</p> : null}
    </section>
  );
}
