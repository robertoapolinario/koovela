import { useState } from 'react';
import { t } from '@koovela/i18n';
import { changeOccurrence, listBranchSeries, type Series } from '@koovela/sdk/series';
import { Alert, Button } from '@koovela/ui-web';
import { problemDetail } from '../../business.ts';

const SCOPES = ['this', 'this_and_following', 'whole_series'] as const;
type Scope = (typeof SCOPES)[number];

export interface SeriesRef {
  readonly seriesId: string;
  readonly sequence: number;
}

export interface SeriesMark extends SeriesRef {
  /** Total de vezes quando a série tem fim por quantidade. */
  readonly occurrenceCount: number | null;
}

/** Vezes de série por agendamento da filial (P06), para a marca "série n/N" e o alcance na agenda (REQ-SER-051). */
export async function loadBranchSeriesMarks(branchId: string): Promise<ReadonlyMap<string, SeriesMark>> {
  const r = await listBranchSeries({ branch_id: branchId }).catch(() => null);
  const items = ((r?.status === 200 ? r.data : null) as { items?: Series[] } | null)?.items ?? [];
  const marks = new Map<string, SeriesMark>();
  for (const s of items) {
    for (const o of s.occurrences) {
      if (o.appointment_id && o.sequence) {
        marks.set(o.appointment_id, { seriesId: s.series_id, sequence: o.sequence, occurrenceCount: s.rule?.ends === 'after_n' ? (s.rule.after_n ?? null) : null });
      }
    }
  }
  return marks;
}

/**
 * Alcance da mudança numa vez de série, na agenda P03 (Spec 013 US3, T026; REQ-SER-030/033): "só esta"
 * por padrão, "esta e as próximas" ou "a série inteira", e se as vezes com horário próprio ficam como estão.
 * Cancelamento pela equipe é do estabelecimento e não gera multa ao consumidor.
 */
export function SeriesScopeDialog({
  seriesRef,
  action,
  start,
  onDone,
  onClose,
}: {
  readonly seriesRef: SeriesRef;
  readonly action: 'reschedule' | 'cancel';
  readonly start?: string | undefined;
  readonly onDone: () => void;
  readonly onClose: () => void;
}) {
  const [scope, setScope] = useState<Scope>('this');
  const [keepOwnTime, setKeepOwnTime] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const r = await changeOccurrence(
        seriesRef.seriesId,
        seriesRef.sequence,
        action,
        { scope, keep_own_time_occurrences: keepOwnTime, ...(action === 'reschedule' && start ? { start: new Date(start).toISOString() } : {}) },
        { headers: { 'Idempotency-Key': crypto.randomUUID() } },
      );
      if (r.status === 200) onDone();
      else setError(problemDetail(r.data, t('series.scope')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="series-scope-title" className="kv-panel kv-stack" data-testid="series-scope-dialog">
      <h2 id="series-scope-title">{t('series.scope')}</h2>
      {error ? <Alert tone="error" title={error} /> : null}
      <fieldset className="kv-stack">
        <legend>{t('series.scope')}</legend>
        {SCOPES.map((v) => (
          <label key={v} className="kv-check">
            <input type="radio" name="series_scope" checked={scope === v} onChange={() => setScope(v)} />
            <span>{t(`series.scope_${v}`)}</span>
          </label>
        ))}
      </fieldset>
      {scope !== 'this' ? (
        <label className="kv-check">
          <input type="checkbox" checked={keepOwnTime} onChange={(e) => setKeepOwnTime(e.target.checked)} />
          <span>{t('series.keep_own_time')}</span>
        </label>
      ) : null}
      <div className="kv-row">
        <Button type="button" variant="primary" disabled={busy} onClick={() => void confirm()} data-testid="series-scope-confirm">
          {action === 'cancel' ? t('appointments.confirm_cancel') : t('appointments.confirm_reschedule')}
        </Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
          {t('series.back')}
        </Button>
      </div>
    </div>
  );
}
