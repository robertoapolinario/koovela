import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { t } from '@koovela/i18n';
import { changeOccurrence, listMySeries, seriesCommand, type Series } from '@koovela/sdk/series';
import { Alert, Button, EmptyState, Skeleton } from '@koovela/ui-web';

export function meta() {
  return [{ title: `${t('series.my_series')} · Koovela` }];
}

type SeriesItem = Series & { readonly local_time?: string; readonly timezone?: string };

/** Parâmetro de volta da criação (W11 → W16). */
const CREATED_PARAM = 'created';

const FEES_ACK_CODE = 'series.fees_ack_required';
/** Corpo sem chaves indefinidas (`exactOptionalPropertyTypes`). */
const clean = (b: CommandBody) => ({
  ...(b.until ? { until: b.until } : {}),
  ...(b.fees_ack !== undefined ? { fees_ack: b.fees_ack } : {}),
  ...(b.without_fees ? { without_fees: true } : {}),
});
type CommandBody = { until?: string | undefined; fees_ack?: boolean | undefined; without_fees?: boolean | undefined };
/** Aviso de multa do comando recusado: confirmar a pausa nunca encerra a série, e o contrário também não. */
type FeesWarning = { readonly seriesId: string; readonly cmd: 'pause' | 'end'; readonly until: string | undefined; readonly detail: string };
type PriceNotice = { readonly notified_at: string; readonly new_terms_from: string; readonly can_end_without_fees: boolean } | null | undefined;
const noticeOf = (s: SeriesItem): PriceNotice => (s as { price_notice?: PriceNotice }).price_notice;
const PAUSED_STATES: readonly string[] = ['paused', 'paused_for_no_shows'];

const fmt = (iso: string, timeZone?: string) => new Date(iso).toLocaleString('pt-BR', { timeZone: timeZone ?? 'America/Sao_Paulo' });

/**
 * W16 · Minhas séries (Spec 013, T016): a regra, o estado e as próximas vezes de cada série. Ocorrência em
 * conflito mostra até 3 horários para escolher antes do prazo (US2, REQ-SER-021/022). Pausar até uma data
 * (≤ 90 dias), retomar e encerrar com o total de multas antes (US4, T030; REQ-SER-040/041); série encerrada
 * convida a criar outra a partir de um agendamento. Mudança de preço ou política mostra o aviso e "encerrar
 * sem custo" até a primeira vez com os novos termos (T040; DF D59).
 */
export default function MySeries() {
  const [items, setItems] = useState<readonly SeriesItem[] | null>(null);
  const [params] = useSearchParams();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pauseUntil, setPauseUntil] = useState<Record<string, string>>({});
  const [feesFor, setFeesFor] = useState<FeesWarning | null>(null);
  const pauseWarned = (seriesId: string, until: string | undefined) => feesFor?.cmd === 'pause' && feesFor.seriesId === seriesId && feesFor.until === until;
  const endWarned = (seriesId: string) => feesFor?.cmd === 'end' && feesFor.seriesId === seriesId;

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

  async function command(seriesId: string, cmd: 'pause' | 'resume' | 'end', body: CommandBody = {}) {
    setBusy(true);
    setError(null);
    try {
      const r = await seriesCommand(seriesId, cmd, clean(body), { headers: { 'Idempotency-Key': crypto.randomUUID() } });
      const problem = r.data as unknown as { code?: string; detail?: string } | undefined;
      if (r.status === 200) setFeesFor(null);
      else if (problem?.code === FEES_ACK_CODE && cmd !== 'resume') setFeesFor({ seriesId, cmd, until: body.until, detail: problem.detail ?? '' });
      else setError(problem?.detail ?? t(`series.${cmd}`));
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
              {s.state === 'ended' ? <p data-testid="series-ended-invite">{t('series.ended_invite')}</p> : null}
              {noticeOf(s)?.can_end_without_fees ? (
                <Alert tone="warning" title={t('series.price_notice', { date: fmt(noticeOf(s)!.new_terms_from, s.timezone) })}>
                  <Button type="button" variant="secondary" disabled={busy} data-testid="series-end-without-fees" onClick={() => void command(s.series_id, 'end', { without_fees: true })}>
                    {t('series.end_without_fees')}
                  </Button>
                </Alert>
              ) : null}
              {s.state === 'active' ? (
                <div className="kv-row" data-testid="series-actions">
                  <label className="kv-field">
                    <span>{t('series.pause_until')}</span>
                    <input
                      type="date"
                      className="kv-input"
                      value={pauseUntil[s.series_id] ?? ''}
                      onChange={(e) => setPauseUntil({ ...pauseUntil, [s.series_id]: e.target.value })}
                    />
                  </label>
                  <Button type="button" variant="secondary" disabled={busy || !pauseUntil[s.series_id]} data-testid="series-pause" onClick={() => void command(s.series_id, 'pause', { until: pauseUntil[s.series_id], fees_ack: pauseWarned(s.series_id, pauseUntil[s.series_id]) })}>
                    {pauseWarned(s.series_id, pauseUntil[s.series_id]) ? t('series.pause_confirm') : t('series.pause')}
                  </Button>
                </div>
              ) : null}
              {PAUSED_STATES.includes(s.state) ? (
                <Button type="button" variant="secondary" disabled={busy} onClick={() => void command(s.series_id, 'resume')}>
                  {t('series.resume')}
                </Button>
              ) : null}
              {s.state !== 'ended' ? (
                <div className="kv-stack">
                  {feesFor?.seriesId === s.series_id ? (
                    <Alert tone="warning" title={t('series.fees_ack')}>
                      {feesFor.detail}
                    </Alert>
                  ) : null}
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy}
                    data-testid="series-end"
                    onClick={() => void command(s.series_id, 'end', { fees_ack: endWarned(s.series_id) })}
                  >
                    {endWarned(s.series_id) ? t('series.end_confirm') : t('series.end')}
                  </Button>
                </div>
              ) : null}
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
