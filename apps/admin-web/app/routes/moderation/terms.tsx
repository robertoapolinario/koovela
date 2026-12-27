import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import { getModerationTerms, listModerationQueue, saveModerationTerms, type GetModerationTerms200, type ModerationTermsVersion } from '@koovela/sdk/reviews';
import { Alert, Button, EmptyState, Icon, Skeleton } from '@koovela/ui-web';

/**
 * G31 · Termos e limites da triagem (spec 016, REQ-AVA-031 e D66; Figma 203:13181): o que faz uma avaliação parar na
 * fila antes de ser publicada. Cada mudança grava uma versão nova, que vale desde já.
 */
export const meta = () => [{ title: `${t('admin.moderation.terms_title')} · Koovela` }];

const LISTS = ['offensive', 'health'] as const;
const TERM_MAX = 60;
const SPIKE_MAX = 1000;
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', dateStyle: 'short' });
type Loaded = GetModerationTerms200 | 'loading' | 'failed' | 'unavailable';

export default function ModerationTerms() {
  const id = useId();
  const [terms, setTerms] = useState<Loaded>('loading');
  const [waiting, setWaiting] = useState(0);
  const [draft, setDraft] = useState<Pick<ModerationTermsVersion, 'offensive' | 'health'> & { spike: string }>({ offensive: [], health: [], spike: '' });
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    const [r, queue] = await Promise.all([getModerationTerms().catch(() => undefined), listModerationQueue().catch(() => undefined)]);
    if (queue?.status === 200) setWaiting(queue.data.counts.held + queue.data.counts.reported);
    if (r?.status !== 200) return setTerms((r?.status as number | undefined) === 404 ? 'unavailable' : 'failed');
    const { offensive, health, spike_min } = r.data.current;
    setDraft({ offensive, health, spike: String(spike_min) });
    setTerms(r.data);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (typeof terms !== 'object') return;
    setBusy(true);
    setNotice(undefined);
    setError(undefined);
    const r = await saveModerationTerms({ base_version: terms.current.version, offensive: draft.offensive, health: draft.health, spike_min: Number(draft.spike) }).catch(() => undefined);
    setBusy(false);
    if (r?.status !== 200) return setError((r?.data as { detail?: string } | undefined)?.detail ?? t('admin.moderation.failed'));
    setNotice(t('admin.moderation.saved', { version: r.data.version }));
    await load();
  }

  return (
    <section className="kv-moderation" data-screen-code="G31">
      <div>
        <h1>{t('admin.moderation.terms_title')}</h1>
        <p>{t('admin.moderation.terms_subtitle')}</p>
      </div>
      <nav className="kv-chip-group" aria-label={t('admin.moderation.title')}>
        <Link className="kv-chip" to="/moderation">
          {t('admin.moderation.queue_tab', { count: waiting })}
        </Link>
        <Link className="kv-chip" to="/moderation/terms" aria-current="page">
          {t('admin.moderation.terms_tab')}
        </Link>
      </nav>
      {notice ? <Alert tone="success" title={notice} /> : null}
      {error ? <Alert tone="error" title={error} /> : null}

      {terms === 'loading' ? (
        <Skeleton shape="card" />
      ) : terms === 'unavailable' ? (
        <EmptyState icon="message" title={t('admin.moderation.unavailable')} />
      ) : terms === 'failed' ? (
        <Alert tone="error" title={t('admin.moderation.failed')}>
          <Button type="button" variant="secondary" onClick={() => void load()}>
            {t('admin.moderation.retry')}
          </Button>
        </Alert>
      ) : (
        <>
          <div className="kv-moderation-terms">
            {LISTS.map((list) => (
              <TermList key={list} list={list} terms={draft[list]} onChange={(next) => setDraft((d) => ({ ...d, [list]: next }))} />
            ))}
          </div>
          <form className="kv-moderation-list" onSubmit={save}>
            <div className="kv-review-card">
              <h2>{t('admin.moderation.spike_title')}</h2>
              <p className="kv-muted">{t('admin.moderation.spike_hint')}</p>
              <div className="kv-moderation-limits">
                <div className="kv-field">
                  <label htmlFor={`${id}-min`}>{t('admin.moderation.spike_min')}</label>
                  <input id={`${id}-min`} type="number" inputMode="numeric" min={1} max={SPIKE_MAX} step={1} required value={draft.spike} aria-describedby={`${id}-min-hint`} onChange={(e) => setDraft((d) => ({ ...d, spike: e.target.value }))} />
                  <small id={`${id}-min-hint`}>{t('admin.moderation.spike_min_hint')}</small>
                </div>
                <div className="kv-field">
                  <label htmlFor={`${id}-factor`}>{t('admin.moderation.spike_factor')}</label>
                  <input id={`${id}-factor`} readOnly value={t('admin.moderation.spike_factor_value')} aria-describedby={`${id}-factor-hint`} />
                  <small id={`${id}-factor-hint`}>{t('admin.moderation.spike_factor_hint')}</small>
                </div>
              </div>
            </div>
            <div className="kv-moderation-foot">
              <p className="kv-muted">{t('admin.moderation.version', { version: terms.current.version, date: day.format(new Date(terms.current.created_at)) })}</p>
              <Button type="button" variant="secondary" aria-expanded={history} aria-controls={`${id}-versions`} onClick={() => setHistory((h) => !h)}>
                {t('admin.moderation.versions')}
              </Button>
              <Button type="submit" loading={busy} disabled={busy}>
                {t('admin.moderation.save')}
              </Button>
            </div>
          </form>
          <ul id={`${id}-versions`} className="kv-plain kv-review-card" aria-label={t('admin.moderation.versions_title')} hidden={!history}>
            {terms.versions.map((v) => (
              <li key={v.version}>
                {t('admin.moderation.version_row', { version: v.version, date: day.format(new Date(v.created_at)), offensive: v.offensive.length, health: v.health.length, spike: v.spike_min })}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function TermList({ list, terms, onChange }: { readonly list: 'offensive' | 'health'; readonly terms: readonly string[]; readonly onChange: (terms: string[]) => void }) {
  const [term, setTerm] = useState('');
  function add(e: FormEvent) {
    e.preventDefault();
    const next = term.trim().toLowerCase();
    if (!terms.includes(next)) onChange([...terms, next]);
    setTerm('');
  }
  return (
    <section className="kv-review-card" data-testid={`terms-${list}`}>
      <h2>{t(`admin.moderation.${list}_title`)}</h2>
      <p className="kv-muted">{t(`admin.moderation.${list}_hint`)}</p>
      <ul className="kv-plain kv-chip-group">
        {terms.map((value) => (
          <li key={value} className="kv-tag">
            {value}
            <button type="button" aria-label={t('admin.moderation.remove_term', { term: value })} onClick={() => onChange(terms.filter((x) => x !== value))}>
              <Icon name="x" />
            </button>
          </li>
        ))}
      </ul>
      <form className="kv-moderation-add" onSubmit={add}>
        <input aria-label={t(`admin.moderation.new_${list}`)} placeholder={t('admin.moderation.new_term')} minLength={2} maxLength={TERM_MAX} required value={term} onChange={(e) => setTerm(e.target.value)} />
        <Button type="submit" variant="secondary" disabled={term.trim().length < 2}>
          {t('admin.moderation.add')}
        </Button>
      </form>
    </section>
  );
}
