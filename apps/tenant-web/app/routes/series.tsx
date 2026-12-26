import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import { changeOccurrence, listBranchSeries, seriesCommand, type Series } from '@koovela/sdk/series';
import { listProfessionals } from '@koovela/sdk/workforce';
import { Alert, Button, EmptyState, Skeleton } from '@koovela/ui-web';
import { problemDetail, useCurrentBusiness } from '../business.ts';

type SeriesItem = Series & {
  readonly professional_id?: string | null;
  readonly consumer_id?: string;
  readonly local_time?: string;
  readonly timezone?: string;
  readonly paused_until?: string | null;
};
interface Pro {
  readonly professional_id: string;
  readonly display_name: string;
}

const STATES = ['active', 'paused', 'paused_for_no_shows', 'awaiting_payment', 'ended'] as const;
const PAUSED_STATES: readonly string[] = ['paused', 'paused_for_no_shows'];
const ACTIVE = 'active';
const ALL = '';
const DAY_MS = 86_400_000;
/** Pausa rápida da equipe: 4 semanas (até 90 dias; REQ-SER-040). */
const STAFF_PAUSE_DAYS = 28;

const fmt = (iso: string, timeZone?: string) => new Date(iso).toLocaleString('pt-BR', { timeZone: timeZone ?? 'America/Sao_Paulo' });

export function meta() {
  return [{ title: `${t('series.manage_title')} · Koovela` }];
}

/**
 * P06 · Gestão de séries recorrentes (Spec 013, T035; REQ-SER-050/051): séries da filial com filtros por
 * estado, profissional e conflito; próximas vezes, conflitos com a escolha de outro horário (US2), pausa,
 * retomada, encerramento e troca de profissional a partir de uma vez (US4, REQ-SER-042). Cancelamento pela
 * equipe é do estabelecimento e não gera multa ao consumidor.
 */
export default function SeriesManagement() {
  const { branches } = useCurrentBusiness();
  const [branchId, setBranchId] = useState('');
  const [state, setState] = useState<string>(ALL);
  const [professionalId, setProfessionalId] = useState(ALL);
  const [inConflict, setInConflict] = useState(false);
  const [pros, setPros] = useState<readonly Pro[]>([]);
  const [items, setItems] = useState<readonly SeriesItem[] | null>(null);
  /** Horários fixos por profissional: séries ativas da filial, sem os filtros da lista (REQ-SER-051). */
  const [fixed, setFixed] = useState<Readonly<Record<string, number>>>({});
  const [transferTo, setTransferTo] = useState<Record<string, { pro: string; from: string }>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!branchId && branches[0]?.branch_id) setBranchId(branches[0].branch_id);
  }, [branches, branchId]);

  useEffect(() => {
    if (!branchId) return;
    void listProfessionals({ branch_id: branchId })
      .catch(() => undefined)
      .then((r) => setPros(r?.status === 200 && Array.isArray(r.data?.items) ? (r.data.items as unknown as Pro[]) : []));
  }, [branchId]);

  const load = useCallback(async () => {
    if (!branchId) return;
    const r = await listBranchSeries({
      branch_id: branchId,
      ...(state ? { state } : {}),
      ...(professionalId ? { professional_id: professionalId } : {}),
      ...(inConflict ? { in_conflict: true } : {}),
    }).catch(() => undefined);
    setItems(r?.status === 200 ? (((r.data ?? {}) as { items?: SeriesItem[] }).items ?? []) : []);
    const active = await listBranchSeries({ branch_id: branchId, state: ACTIVE }).catch(() => undefined);
    const counts: Record<string, number> = {};
    for (const s of active?.status === 200 ? (((active.data ?? {}) as { items?: SeriesItem[] }).items ?? []) : []) {
      if (s.state === ACTIVE && s.professional_id) counts[s.professional_id] = (counts[s.professional_id] ?? 0) + 1;
    }
    setFixed(counts);
  }, [branchId, state, professionalId, inConflict]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(run: () => Promise<{ status: number; data: unknown }>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await run();
      if (r.status !== 200) setError(problemDetail(r.data, fallback));
      await load();
    } finally {
      setBusy(false);
    }
  }

  const idem = () => ({ headers: { 'Idempotency-Key': crypto.randomUUID() } });
  const proName = (id?: string | null) => pros.find((p) => p.professional_id === id)?.display_name ?? '';

  const fixedPros = pros.filter((p) => fixed[p.professional_id]).sort((a, b) => (fixed[b.professional_id] ?? 0) - (fixed[a.professional_id] ?? 0));

  return (
    <section className="kv-panel kv-stack" data-screen-code="P06">
      <p>
        <Link to="/agenda" className="kv-auth-link">
          {t('appointments.back_to_agenda')}
        </Link>
      </p>
      <div className="kv-split">
        <h1>{t('series.manage_title')}</h1>
        <div className="kv-row">
          <Button asChild variant="secondary" data-testid="series-settings-link">
            <Link to="/series/settings">{t('series.settings_link')}</Link>
          </Button>
          <Button asChild variant="primary">
            <Link to="/series/new">{t('series.new_short')}</Link>
          </Button>
        </div>
      </div>
      {error ? <Alert tone="error" title={error} /> : null}
      <div className="kv-row" data-testid="series-filters">
        <label className="kv-field">
          <span>{t('series.branch')}</span>
          <select className="kv-select" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            {branches.map((b) => (
              <option key={b.branch_id} value={b.branch_id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label className="kv-field">
          <span>{t('series.filter_state')}</span>
          <select className="kv-select" value={state} onChange={(e) => setState(e.target.value)}>
            <option value={ALL}>{t('series.filter_all')}</option>
            {STATES.map((s) => (
              <option key={s} value={s}>
                {t(`series.state_${s}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="kv-field">
          <span>{t('series.filter_professional')}</span>
          <select className="kv-select" value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}>
            <option value={ALL}>{t('series.filter_all')}</option>
            {pros.map((p) => (
              <option key={p.professional_id} value={p.professional_id}>
                {p.display_name}
              </option>
            ))}
          </select>
        </label>
        <label className="kv-check">
          <input type="checkbox" checked={inConflict} onChange={(e) => setInConflict(e.target.checked)} />
          <span>{t('series.filter_in_conflict')}</span>
        </label>
      </div>

      {items === null ? (
        <Skeleton shape="card" />
      ) : items.length === 0 ? (
        <EmptyState title={t('series.manage_title')}>{t('series.manage_empty')}</EmptyState>
      ) : (
        <ul className="kv-stack" data-testid="p06-list">
          {items.map((s) => {
            const future = s.occurrences.filter((o) => o.planned_start && new Date(o.planned_start).getTime() > Date.now());
            const transfer = transferTo[s.series_id] ?? { pro: '', from: String(future[0]?.sequence ?? '') };
            return (
              <li key={s.series_id} className="kv-card kv-stack" data-testid="p06-series">
                <p>
                  <strong>
                    {t('series.rule_summary', { frequency: t(`series.frequency_${s.rule?.frequency ?? 'weekly'}`), time: s.local_time ?? '' })}
                  </strong>{' '}
                  · {proName(s.professional_id)} · {t(`series.state_${s.state}`)}
                </p>
                <ol className="kv-stack">
                  {future.map((o) => (
                    <li key={o.sequence}>
                      {t('series.occurrence_number', { n: o.sequence ?? 0 })} · {fmt(o.planned_start!, s.timezone)}
                      {o.state === 'in_conflict' ? (
                        <span className="kv-danger">
                          {' '}
                          · {t('series.occurrence_in_conflict', { deadline: o.conflict_deadline ? fmt(o.conflict_deadline, s.timezone) : '' })}
                        </span>
                      ) : null}
                      {o.state === 'skipped' ? <span className="kv-muted"> · {t('series.occurrence_skipped_label')}</span> : null}
                      {o.state === 'in_conflict' && o.alternatives?.length ? (
                        <div className="kv-row" data-testid="p06-alternatives" aria-label={t('series.alternatives')}>
                          {o.alternatives.map((alt, i) => (
                            <Button
                              key={`${alt.start}-${alt.professional_id}`}
                              type="button"
                              variant="secondary"
                              disabled={busy}
                              onClick={() =>
                                void act(() => changeOccurrence(s.series_id, o.sequence ?? 0, 'choose-alternative', { scope: 'this', alternative_index: i }, idem()), t('series.choose_alternative'))
                              }
                            >
                              {fmt(alt.start!, s.timezone)}
                            </Button>
                          ))}
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ol>
                {s.state !== 'ended' ? (
                  <div className="kv-row" data-testid="p06-actions">
                    {s.state === 'active' ? (
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          void act(() => seriesCommand(s.series_id, 'pause', { until: new Date(Date.now() + STAFF_PAUSE_DAYS * DAY_MS).toISOString().slice(0, 10) }, idem()), t('series.pause'))
                        }
                      >
                        {t('series.pause_weeks', { n: STAFF_PAUSE_DAYS / 7 })}
                      </Button>
                    ) : null}
                    {PAUSED_STATES.includes(s.state) ? (
                      <Button type="button" variant="secondary" disabled={busy} onClick={() => void act(() => seriesCommand(s.series_id, 'resume', {}, idem()), t('series.resume'))}>
                        {t('series.resume')}
                      </Button>
                    ) : null}
                    <Button type="button" variant="secondary" disabled={busy} onClick={() => void act(() => seriesCommand(s.series_id, 'end', {}, idem()), t('series.end'))}>
                      {t('series.end')}
                    </Button>
                  </div>
                ) : null}
                {s.state !== 'ended' && future.length > 0 ? (
                  <fieldset className="kv-row" data-testid="p06-transfer">
                    <legend>{t('series.transfer')}</legend>
                    <label className="kv-field">
                      <span>{t('series.transfer_to')}</span>
                      <select
                        className="kv-select"
                        value={transfer.pro}
                        onChange={(e) => setTransferTo({ ...transferTo, [s.series_id]: { ...transfer, pro: e.target.value } })}
                      >
                        <option value={ALL}>{t('appointments.select_placeholder')}</option>
                        {pros
                          .filter((p) => p.professional_id !== s.professional_id)
                          .map((p) => (
                            <option key={p.professional_id} value={p.professional_id}>
                              {p.display_name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label className="kv-field">
                      <span>{t('series.transfer_from')}</span>
                      <select
                        className="kv-select"
                        value={transfer.from}
                        onChange={(e) => setTransferTo({ ...transferTo, [s.series_id]: { ...transfer, from: e.target.value } })}
                      >
                        {future.map((o) => (
                          <option key={o.sequence} value={String(o.sequence)}>
                            {t('series.occurrence_number', { n: o.sequence ?? 0 })} · {fmt(o.planned_start!, s.timezone)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Button
                      type="button"
                      variant="primary"
                      disabled={busy || !transfer.pro || !transfer.from}
                      onClick={() =>
                        void act(
                          () => seriesCommand(s.series_id, 'transfer-professional', { professional_id: transfer.pro, from_sequence: Number(transfer.from) }, idem()),
                          t('series.transfer'),
                        )
                      }
                    >
                      {t('series.transfer_confirm')}
                    </Button>
                  </fieldset>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {fixedPros.length > 0 ? (
        <div className="kv-card kv-stack" data-testid="p06-fixed">
          <h2>{t('series.fixed_title')}</h2>
          <ul className="kv-plain kv-stack">
            {fixedPros.map((p) => (
              <li key={p.professional_id} className="kv-split">
                <span>{p.display_name}</span>
                <span>{fixed[p.professional_id] === 1 ? t('series.fixed_count_one') : t('series.fixed_count', { n: fixed[p.professional_id] ?? 0 })}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
