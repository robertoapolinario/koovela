import { useState } from 'react';
import { t } from '@koovela/i18n';
import type { CareNoteView } from '@koovela/sdk/care-notes';
import { Button } from '@koovela/ui-web';

const SHORT_LIST = 2;

/** "Anotações anteriores" da KD2: as que o servidor deixou a pessoa ler, da mais recente à mais antiga (Figma 213:1942; US2). */
export function PreviousNotes({ notes }: { readonly notes: readonly CareNoteView[] }) {
  const [all, setAll] = useState(false);
  if (notes.length === 0) return null;
  return (
    <section className="kv-panel kv-stack" aria-label={t('care_notes.previous_title')} data-testid="kd2-previous-notes">
      <div className="kv-split">
        <h3>{t('care_notes.previous_title')}</h3>
        {notes.length > SHORT_LIST ? (
          <Button type="button" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>
            {t(all ? 'care_notes.see_less' : 'care_notes.see_all')}
          </Button>
        ) : null}
      </div>
      <ul className="kv-plain kv-stack">
        {(all ? notes : notes.slice(0, SHORT_LIST)).map((n) => (
          <li key={n.note_id}>
            <strong>{heading(n)}</strong>
            <p className="kv-muted kv-preline">{n.body}</p>
            {n.addenda.map((a) => (
              <p key={a.addendum_id} className="kv-muted">
                {t('records.addendum', { date: new Date(a.created_at).toLocaleDateString('pt-BR'), body: a.body })}
              </p>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}

function heading(n: CareNoteView): string {
  const date = new Date(n.saved_at).toLocaleDateString('pt-BR');
  if (n.is_author) return t('care_notes.yours', { date });
  return n.author_name ? t('care_notes.by', { date, name: n.author_name }) : date;
}
