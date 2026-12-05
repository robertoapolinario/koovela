import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import {
  cancelTimeOff,
  createTimeOff,
  getMyProProfile,
  listSwaps,
  listTimeOff,
  progressSwap,
  type SelfProProfile,
  type ShiftSwapItem,
  type TimeOffItem,
} from '@koovela/sdk/workforce';
import { problemDetail } from '../../business.ts';

/** KD4 · Minhas folgas e trocas de turno (spec 007 US3/US4, /pro/time-off). */
export const meta = () => [{ title: `${t('nav.pro.time_off_and_swaps')} · Koovela` }];

export default function ProTimeOffPage() {
  const [me, setMe] = useState<SelfProProfile>();
  const [timeOffs, setTimeOffs] = useState<TimeOffItem[]>([]);
  const [swaps, setSwaps] = useState<ShiftSwapItem[]>([]);
  const [kind, setKind] = useState<'vacation' | 'day_off' | 'absence' | 'block' | 'other'>('day_off');
  const [start, setStart] = useState(() => `${new Date().toISOString().slice(0, 10)}T09:00`);
  const [end, setEnd] = useState(() => `${new Date().toISOString().slice(0, 10)}T18:00`);
  const [reason, setReason] = useState('');
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    const [pr, to, sw] = await Promise.all([
      getMyProProfile().catch(() => undefined),
      listTimeOff().catch(() => undefined),
      listSwaps().catch(() => undefined),
    ]);
    if (pr?.status === 200) setMe(pr.data);
    if (to?.status === 200 && Array.isArray(to.data?.items)) setTimeOffs(to.data.items);
    if (sw?.status === 200 && Array.isArray(sw.data?.items)) setSwaps(sw.data.items);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function submitTimeOff(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    setNotice(undefined);
    const r = await createTimeOff({
      ...(me?.professional_id ? { professional_id: me.professional_id } : {}),
      starts_at: new Date(start).toISOString(),
      ends_at: new Date(end).toISOString(),
      kind,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    });
    if (r.status >= 300) return setError(problemDetail(r.data, t('business.error')));
    setReason('');
    setNotice(t('workforce.time_off_created'));
    await load();
  }

  return (
    <section className="kv-stack" data-screen-code="KD4">
      <h1>{t('nav.pro.time_off_and_swaps')}</h1>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}

      <form className="kv-panel kv-stack" onSubmit={submitTimeOff} aria-label={t('workforce.time_off_title')}>
        <h2>{t('workforce.time_off_title')}</h2>
        <div className="kv-row">
          <label className="kv-field">
            <span>{t('workforce.time_off_kind')}</span>
            <select className="kv-select" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="day_off">{t('workforce.time_off_day_off')}</option>
              <option value="vacation">{t('workforce.time_off_vacation')}</option>
              <option value="absence">{t('workforce.time_off_absence')}</option>
              <option value="block">{t('workforce.time_off_block')}</option>
              <option value="other">{t('workforce.time_off_other')}</option>
            </select>
          </label>
          <Field label={t('workforce.start_time')} name="pro_to_start" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} />
          <Field label={t('workforce.end_time')} name="pro_to_end" type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
        </div>
        <Field label={t('workforce.time_off_reason')} name="pro_to_reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        <Button type="submit">{t('workforce.request_time_off')}</Button>
      </form>

      <ul className="kv-plain kv-stack">
        {timeOffs.map((item) => (
          <li key={item.time_off_id} className="kv-device" data-testid="pro-timeoff-row">
            <div>
              <strong>{item.kind}</strong> · <span className="kv-badge">{item.state}</span>
              <p className="kv-muted">
                {item.starts_at} → {item.ends_at}
              </p>
            </div>
            {item.state === 'requested' || item.state === 'approved' ? (
              <Button type="button" variant="secondary" onClick={() => void cancelTimeOff(item.time_off_id).then(() => load())}>
                {t('workforce.cancel')}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>

      <h2>{t('workforce.swaps_title')}</h2>
      <ul className="kv-plain kv-stack">
        {swaps.map((sw) => (
          <li key={sw.swap_id} className="kv-device" data-testid="pro-swap-row">
            <div>
              <strong>
                {sw.proposer_name ?? sw.proposer_id} ↔ {sw.peer_name ?? sw.peer_id}
              </strong>
              <p className="kv-muted">
                {sw.date_a} / {sw.date_b} · {sw.state}
              </p>
            </div>
            {sw.state === 'proposed' ? (
              <Button type="button" variant="secondary" onClick={() => void progressSwap(sw.swap_id, 'accept').then(() => load())}>
                {t('workforce.accept_swap')}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
