import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { changeOccurrence, listMySeries, type Series } from '@koovela/sdk/series';
import { Alert, Button, EmptyState, Skeleton } from '@koovela/ui-web';

export function meta() {
  return [{ title: `${t('series.my_series')} · Koovela` }];
}

type SeriesItem = Series & { readonly local_time?: string; readonly timezone?: string };

/** Parâmetro de volta da criação (W11 → W16). */
const CREATED_PARAM = 'created';

const fmt = (iso: string, timeZone?: string) => new Date(iso).toLocaleString('pt-BR', { timeZone: timeZone ?? 'America/Sao_Paulo' });

/**
 * W16 · Minhas séries (Spec 013, T016): a regra, o estado e as próximas vezes de cada série. Ocorrência em
 * conflito mostra até 3 horários para escolher antes do prazo (US2, REQ-SER-021/022).
 */
export default function MySeries() {
  const [items, setItems] = useState<readonly SeriesItem[] | null>(null);
  const [params] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await listMySeries();
    const data = (r.data ?? {}) as { items?: SeriesItem[] };
    setItems(r.status === 200 ? (data.items ?? []) : []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function choose(seriesId: string, sequence: number, index: number) {
    setBusy(true);
    setError(null);
    try {
      const r = await changeOccurrence(seriesId, sequence, 'choose-alternative', { scope: 'this', alternative_index: index }, { headers: { 'Idempotency-Key': crypto.randomUUID() } });
      if (r.status !== 200) setError((r.data as unknown as { detail?: string } | undefined)?.detail ?? t('series.choose_alternative'));
      await load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="kv-panel kv-stack" data-screen-code="W16">
      <h1>{t('series.my_series')}</h1>
      {params.get(CREATED_PARAM) ? <Alert tone="success" title={t('series.created')} /> : null}
      {error ? <Alert tone="error" title={error} /> : null}
      {items === null ? (
        <Skeleton shape="card" />
      ) : items.length === 0 ? (
        <EmptyState title={t('series.my_series')}>{t('series.empty')}</EmptyState>
      ) : (
        <ul className="kv-stack" data-testid="series-list">
          {items.map((s) => (
            <li key={s.series_id} className="kv-card kv-stack" data-testid="series-item">
              <p>
                <strong>
                  {t('series.rule_summary', {
                    frequency: t(`series.frequency_${s.rule?.frequency ?? 'weekly'}`),
                    time: s.local_time ?? '',
                  })}
                </strong>
              </p>
              <p className="kv-muted">{t(`series.state_${s.state}`)}</p>
              <h2>{t('series.next_occurrences')}</h2>
              <ol className="kv-stack">
                {s.occurrences
                  .filter((o) => o.planned_start && new Date(o.planned_start).getTime() > Date.now())
                  .map((o) => (
                    <li key={o.sequence}>
                      {t('series.occurrence_number', { n: o.sequence ?? 0 })} · {fmt(o.planned_start!, s.timezone)}
                      {o.state === 'in_conflict' && o.conflict_deadline ? (
                        <span className="kv-danger"> · {t('series.occurrence_in_conflict', { deadline: fmt(o.conflict_deadline, s.timezone) })}</span>
                      ) : null}
                      {o.state === 'in_conflict' && o.alternatives?.length ? (
                        <div className="kv-row" data-testid="series-alternatives" aria-label={t('series.alternatives')}>
                          {o.alternatives.map((alt, i) => (
                            <Button
                              key={`${alt.start}-${alt.professional_id}`}
                              type="button"
                              variant="secondary"
                              disabled={busy}
                              onClick={() => void choose(s.series_id, o.sequence ?? 0, i)}
                            >
                              {fmt(alt.start!, s.timezone)}
                            </Button>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  ))}
              </ol>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
