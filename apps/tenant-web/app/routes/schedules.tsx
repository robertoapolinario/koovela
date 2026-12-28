import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import {
  cancelTimeOff,
  createSchedule,
  createTimeOff,
  decideTimeOff,
  listProfessionals,
  listSchedules,
  listSwaps,
  listTimeOff,
  progressSwap,
  proposeSwap,
  type ProfessionalSummary,
  type ScheduleItem,
  type ShiftSwapItem,
  type TimeOffItem,
} from '@koovela/sdk/workforce';
import { WorkforceTabs } from '../components/workforce/WorkforceTabs.tsx';
import { activeScheduleFor, mergeScheduleDay } from '../components/workforce/schedule-merge.ts';
import { problemDetail, useCurrentBusiness } from '../business.ts';

/**
 * P17 · Escalas, folgas e trocas (spec 007 US2/US3/US4):
 * definição de escala semanal com aviso de horário fora do expediente da filial,
 * solicitação/aprovação/recusa de folgas e fluxo de trocas de turno entre colegas.
 */
export const meta = () => [{ title: `${t('workforce.schedules_title')} · Koovela` }];

export default function SchedulesPage() {
  const { business, branches } = useCurrentBusiness();
  const [pros, setPros] = useState<ProfessionalSummary[]>([]);
  const [selectedPro, setSelectedPro] = useState('');
  const [branchId, setBranchId] = useState('');
  const [schedules, setSchedules] = useState<ScheduleItem[]>([]);
  const [timeOffs, setTimeOffs] = useState<TimeOffItem[]>([]);
  const [swaps, setSwaps] = useState<ShiftSwapItem[]>([]);
  const [weekday, setWeekday] = useState('1');
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('18:00');
  const [validFrom, setValidFrom] = useState(() => new Date().toISOString().slice(0, 10));
  const [toKind, setToKind] = useState<'vacation' | 'day_off' | 'absence' | 'block' | 'other'>('day_off');
  const [toStart, setToStart] = useState(() => `${new Date().toISOString().slice(0, 10)}T09:00`);
  const [toEnd, setToEnd] = useState(() => `${new Date().toISOString().slice(0, 10)}T18:00`);
  const [toReason, setToReason] = useState('');
  const [peerId, setPeerId] = useState('');
  const [dateA, setDateA] = useState(() => new Date().toISOString().slice(0, 10));
  const [dateB, setDateB] = useState(() => new Date().toISOString().slice(0, 10));
  const [notice, setNotice] = useState<string>();
  const [warning, setWarning] = useState<string>();
  const [error, setError] = useState<string>();

  const loadAll = useCallback(async (businessId: string, activeBranchId: string, activePro: string) => {
    const [pr, to, sw] = await Promise.all([
      listProfessionals({ business_id: businessId }).catch(() => undefined),
      listTimeOff(activeBranchId ? { branch_id: activeBranchId } : undefined).catch(() => undefined),
      listSwaps(activeBranchId ? { branch_id: activeBranchId } : undefined).catch(() => undefined),
    ]);
    if (pr?.status === 200 && Array.isArray(pr.data?.items)) {
      setPros(pr.data.items);
      const firstId = activePro || pr.data.items[0]?.professional_id || '';
      if (!activePro && firstId) setSelectedPro(firstId);
      if (firstId) {
        const sc = await listSchedules(firstId).catch(() => undefined);
        if (sc?.status === 200 && Array.isArray(sc.data?.items)) setSchedules(sc.data.items);
      }
    }
    if (to?.status === 200 && Array.isArray(to.data?.items)) setTimeOffs(to.data.items);
    if (sw?.status === 200 && Array.isArray(sw.data?.items)) setSwaps(sw.data.items);
  }, []);

  useEffect(() => {
    if (!branchId && branches[0]) setBranchId(branches[0].branch_id);
  }, [branches, branchId]);

  useEffect(() => {
    if (business) void loadAll(business.business_id, branchId, selectedPro);
  }, [business, branchId, selectedPro, loadAll]);

  if (!business) {
    return (
      <section className="kv-stack" data-screen-code="P17">
        <WorkforceTabs />
        <p className="kv-muted">{t('business.loading')}</p>
      </section>
    );
  }
  const activeBiz = business;

  async function saveSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPro || !branchId) return;
    setError(undefined);
    setWarning(undefined);
    setNotice(undefined);
    const intervals = mergeScheduleDay(schedules, branchId, validFrom, {
      weekday: Number(weekday),
      start,
      end,
    });
    const r = await createSchedule(selectedPro, {
      branch_id: branchId,
      valid_from: validFrom,
      intervals,
    });
    if (r.status >= 300) return setError(problemDetail(r.data, t('business.error')));
    if (r.status === 201 && r.data.outside_opening_hours) setWarning(t('workforce.outside_hours_warning'));
    setNotice(t('workforce.schedule_saved'));
    await loadAll(activeBiz.business_id, branchId, selectedPro);
  }

  async function submitTimeOff(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPro) return;
    setError(undefined);
    setNotice(undefined);
    const r = await createTimeOff({
      professional_id: selectedPro,
      starts_at: new Date(toStart).toISOString(),
      ends_at: new Date(toEnd).toISOString(),
      kind: toKind,
      ...(toReason.trim() ? { reason: toReason.trim() } : {}),
    });
    if (r.status >= 300) return setError(problemDetail(r.data, t('business.error')));
    setToReason('');
    setNotice(t('workforce.time_off_created'));
    await loadAll(activeBiz.business_id, branchId, selectedPro);
  }

  async function decide(id: string, action: 'approve' | 'reject') {
    setError(undefined);
    const r = await decideTimeOff(id, { decision: action });
    if (r.status >= 300) return setError(problemDetail(r.data, t('business.error')));
    await loadAll(activeBiz.business_id, branchId, selectedPro);
  }

  async function cancelTo(id: string) {
    setError(undefined);
    const r = await cancelTimeOff(id);
    if (r.status >= 300) return setError(problemDetail(r.data, t('business.error')));
    await loadAll(activeBiz.business_id, branchId, selectedPro);
  }

  async function submitSwap(e: React.FormEvent) {
    e.preventDefault();
    if (!peerId || !branchId) return;
    setError(undefined);
    const r = await proposeSwap({
      branch_id: branchId,
      peer_id: peerId,
      date_a: dateA,
      date_b: dateB,
    });
    if (r.status >= 300) return setError(problemDetail(r.data, t('business.error')));
    await loadAll(activeBiz.business_id, branchId, selectedPro);
  }

  async function advanceSwap(swapId: string, action: 'accept' | 'approve' | 'reject' | 'cancel') {
    setError(undefined);
    const r = await progressSwap(swapId, action);
    if (r.status >= 300) return setError(problemDetail(r.data, t('business.error')));
    await loadAll(activeBiz.business_id, branchId, selectedPro);
  }

  return (
    <section className="kv-stack" data-screen-code="P17">
      <h1>{t('workforce.schedules_title')}</h1>
      <WorkforceTabs />
      {notice ? <p role="status">{notice}</p> : null}
      {warning ? <p role="status">{warning}</p> : null}
      {error ? <p role="alert">{error}</p> : null}

      <div className="kv-row">
        <label className="kv-field">
          <span>{t('staff.team.col_member')}</span>
          <select className="kv-select" value={selectedPro} onChange={(e) => setSelectedPro(e.target.value)}>
            {pros.map((p) => (
              <option key={p.professional_id} value={p.professional_id}>
                {p.display_name}
              </option>
            ))}
          </select>
        </label>
        <label className="kv-field">
          <span>{t('nav.tenant.settings')}</span>
          <select className="kv-select" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            {branches.map((b) => (
              <option key={b.branch_id} value={b.branch_id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <form className="kv-panel kv-stack" onSubmit={saveSchedule} aria-label={t('workforce.schedule_title')}>
        <h2>{t('workforce.schedule_title')}</h2>
        <div className="kv-row">
          <label className="kv-field">
            <span>{t('workforce.weekday')}</span>
            <select className="kv-select" value={weekday} onChange={(e) => setWeekday(e.target.value)}>
              {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                <option key={d} value={String(d)}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <Field label={t('workforce.start_time')} name="start_time" type="time" value={start} onChange={(e) => setStart(e.target.value)} />
          <Field label={t('workforce.end_time')} name="end_time" type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
          <Field label={t('workforce.valid_from')} name="valid_from" type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
        </div>
        <Button type="submit" disabled={!selectedPro || !branchId}>
          {t('workforce.save_schedule')}
        </Button>
      </form>

      <ul className="kv-plain kv-stack">
        {(() => {
          const active = branchId ? activeScheduleFor(schedules, branchId, validFrom) : undefined;
          const visible = active ? [active] : schedules.filter((s) => !branchId || s.branch_id === branchId);
          return visible.map((s) => (
            <li key={s.schedule_id} className="kv-device" data-testid="schedule-row">
              <strong>{s.valid_from}</strong>
              <span>{s.intervals.map((iv) => `${iv.weekday}: ${iv.start}-${iv.end}`).join(', ')}</span>
            </li>
          ));
        })()}
      </ul>

      <form className="kv-panel kv-stack" onSubmit={submitTimeOff} aria-label={t('workforce.time_off_title')}>
        <h2>{t('workforce.time_off_title')}</h2>
        <div className="kv-row">
          <label className="kv-field">
            <span>{t('workforce.time_off_kind')}</span>
            <select className="kv-select" value={toKind} onChange={(e) => setToKind(e.target.value as typeof toKind)}>
              <option value="day_off">{t('workforce.time_off_day_off')}</option>
              <option value="vacation">{t('workforce.time_off_vacation')}</option>
              <option value="absence">{t('workforce.time_off_absence')}</option>
              <option value="block">{t('workforce.time_off_block')}</option>
              <option value="other">{t('workforce.time_off_other')}</option>
            </select>
          </label>
          <Field label={t('workforce.start_time')} name="to_start" type="datetime-local" value={toStart} onChange={(e) => setToStart(e.target.value)} />
          <Field label={t('workforce.end_time')} name="to_end" type="datetime-local" value={toEnd} onChange={(e) => setToEnd(e.target.value)} />
        </div>
        <Field label={t('workforce.time_off_reason')} name="to_reason" value={toReason} onChange={(e) => setToReason(e.target.value)} />
        <Button type="submit" variant="secondary" disabled={!selectedPro}>
          {t('workforce.request_time_off')}
        </Button>
      </form>

      <ul className="kv-plain kv-stack">
        {timeOffs.map((item) => (
          <li key={item.time_off_id} className="kv-device" data-testid="timeoff-row">
            <div>
              <strong>{item.display_name ?? item.professional_id}</strong>{' '}
              <span className="kv-badge" data-status={item.state}>
                {item.state}
              </span>
              <p className="kv-muted">
                {item.kind} · {item.starts_at} → {item.ends_at}
              </p>
              {item.reason ? <p>{item.reason}</p> : null}
            </div>
            <div className="kv-row">
              {item.state === 'requested' ? (
                <>
                  <Button type="button" variant="secondary" onClick={() => void decide(item.time_off_id, 'approve')}>
                    {t('workforce.approve')}
                  </Button>
                  <Button type="button" variant="secondary" onClick={() => void decide(item.time_off_id, 'reject')}>
                    {t('workforce.reject')}
                  </Button>
                </>
              ) : null}
              {item.state === 'requested' || item.state === 'approved' ? (
                <Button type="button" variant="secondary" onClick={() => void cancelTo(item.time_off_id)}>
                  {t('workforce.cancel')}
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>

      <form className="kv-panel kv-stack" onSubmit={submitSwap} aria-label={t('workforce.swaps_title')}>
        <h2>{t('workforce.swaps_title')}</h2>
        <div className="kv-row">
          <label className="kv-field">
            <span>{t('workforce.swap_peer')}</span>
            <select className="kv-select" value={peerId} onChange={(e) => setPeerId(e.target.value)}>
              <option value="">—</option>
              {pros
                .filter((p) => p.professional_id !== selectedPro)
                .map((p) => (
                  <option key={p.professional_id} value={p.professional_id}>
                    {p.display_name}
                  </option>
                ))}
            </select>
          </label>
          <Field label={t('workforce.swap_date_a')} name="swap_a" type="date" value={dateA} onChange={(e) => setDateA(e.target.value)} />
          <Field label={t('workforce.swap_date_b')} name="swap_b" type="date" value={dateB} onChange={(e) => setDateB(e.target.value)} />
        </div>
        <Button type="submit" variant="secondary" disabled={!selectedPro || !peerId || !branchId}>
          {t('workforce.propose_swap')}
        </Button>
      </form>

      <ul className="kv-plain kv-stack">
        {swaps.map((sw) => (
          <li key={sw.swap_id} className="kv-device" data-testid="swap-row">
            <div>
              <strong>
                {sw.proposer_name ?? sw.proposer_id} ↔ {sw.peer_name ?? sw.peer_id}
              </strong>
              <p className="kv-muted">
                {sw.date_a} / {sw.date_b} · {sw.state}
              </p>
            </div>
            <div className="kv-row">
              {sw.state === 'proposed' ? (
                <Button type="button" variant="secondary" onClick={() => void advanceSwap(sw.swap_id, 'accept')}>
                  {t('workforce.accept_swap')}
                </Button>
              ) : null}
              {sw.state === 'peer_accepted' ? (
                <>
                  <Button type="button" variant="secondary" onClick={() => void advanceSwap(sw.swap_id, 'approve')}>
                    {t('workforce.approve')}
                  </Button>
                  <Button type="button" variant="secondary" onClick={() => void advanceSwap(sw.swap_id, 'reject')}>
                    {t('workforce.reject')}
                  </Button>
                </>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
