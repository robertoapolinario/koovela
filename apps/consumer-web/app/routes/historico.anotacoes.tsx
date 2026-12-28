import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { listMyCareNotes, type CareNoteView } from '@koovela/sdk/care-notes';
import { Alert, EmptyState } from '@koovela/ui-web';

const fmtDate = (iso: string) => new Date(iso).toLocaleString('pt-BR');

/**
 * W06 · Anotações no histórico do consumidor na web (spec 020 US2, T020).
 */
export default function ConsumerCareNotesWeb() {
  const [items, setItems] = useState<readonly CareNoteView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void listMyCareNotes()
      .then((res) => {
        if (res.status === 200) setItems(res.data.items);
        else setError(t('care_notes.consumer_error'));
      })
      .catch(() => setError(t('care_notes.consumer_error')))
      .finally(() => setLoading(false));
  }, []);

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
        <article key={note.note_id} className="kv-card kv-stack" data-testid="w06-note-card">
          <span className="kv-muted">{fmtDate(note.saved_at)}</span>
          <p>{note.body}</p>
          {note.addenda.map((a) => (
            <div key={a.addendum_id} className="kv-stack">
              <span className="kv-muted">{fmtDate(a.created_at)}</span>
              <p>{a.body}</p>
            </div>
          ))}
        </article>
      ))}
    </section>
  );
}
