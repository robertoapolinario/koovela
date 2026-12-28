import { t } from '@koovela/i18n';
import type { CareNoteView } from '@koovela/sdk/care-notes';

const fmt = (iso: string) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const fmtDay = (iso: string) => new Date(iso).toLocaleDateString('pt-BR');

/** Anotação com autor, data e adendos (Figma W06 211:2012; spec 020 US2 e US4). */
export function CareNoteCard({ note }: { readonly note: CareNoteView }) {
  return (
    <article className="kv-card kv-stack" data-testid="w06-note-card">
      <h2>{t('care_notes.card_title')}</h2>
      <span className="kv-muted">{note.author_name ? t('care_notes.card_by', { name: note.author_name, date: fmt(note.saved_at) }) : fmt(note.saved_at)}</span>
      <p className="kv-preline">{note.body}</p>
      {note.addenda.map((a) => (
        <div key={a.addendum_id} className="kv-panel kv-stack">
          <span className="kv-muted">
            {a.author_name ? t('care_notes.card_addendum_by', { name: a.author_name, date: fmtDay(a.created_at) }) : t('care_notes.card_addendum', { date: fmtDay(a.created_at) })}
          </span>
          <p className="kv-preline">{a.body}</p>
        </div>
      ))}
    </article>
  );
}
