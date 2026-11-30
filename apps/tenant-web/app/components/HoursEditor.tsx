import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button } from '@koovela/ui-web';
import { getHolidaySuggestions, getOpeningHours, setOpeningHours } from '@koovela/sdk/business';
import { problemDetail } from '../business.ts';

/**
 * Horário semanal e exceções de uma filial (spec 005; Figma 13:2682, P18; e o passo O04): dia aberto ou
 * fechado, um ou mais intervalos, feriados sugeridos para confirmar e exceções manuais. Salvar nunca
 * cancela agendamento: a resposta diz quantos ficam fora, quando a agenda (009) existir.
 */
type Interval = { start: string; end: string };
type Exception = { date: string; kind: 'closed' | 'special_hours'; intervals: Interval[]; source: 'suggested_holiday' | 'manual'; holiday_code?: string | null; confirmed?: boolean };
type Hours = { timezone: string; weekly: { weekday: number; intervals: Interval[] }[]; exceptions: Exception[] };
const DAYS = [1, 2, 3, 4, 5, 6, 7] as const;
const fmtDay = (d: string) => new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));

export function HoursEditor({ branchId, onSaved }: { readonly branchId: string; readonly onSaved?: () => void }) {
  const [hours, setHours] = useState<Hours>();
  const [names, setNames] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [newDate, setNewDate] = useState('');

  useEffect(() => {
    void (async () => {
      const r = await getOpeningHours(branchId).catch(() => undefined);
      if (r?.status === 200) setHours(r.data as unknown as Hours);
      const h = await getHolidaySuggestions(branchId, { year: new Date().getFullYear() }).catch(() => undefined);
      if (h?.status === 200) setNames(Object.fromEntries(((h.data as unknown as { items: { date: string; name: string }[] }).items ?? []).map((x) => [x.date, x.name])));
    })();
  }, [branchId]);

  if (!hours) return <p className="kv-muted">{t('business.loading')}</p>;
  const day = (wd: number) => hours.weekly.find((d) => d.weekday === wd) ?? { weekday: wd, intervals: [] };
  const setDay = (wd: number, intervals: Interval[]) => setHours({ ...hours, weekly: [...hours.weekly.filter((d) => d.weekday !== wd), { weekday: wd, intervals }].sort((a, b) => a.weekday - b.weekday) });
  const setException = (date: string, patch: Partial<Exception> | null) =>
    setHours({ ...hours, exceptions: patch === null ? hours.exceptions.filter((e) => e.date !== date) : hours.exceptions.map((e) => (e.date === date ? { ...e, ...patch } : e)) });

  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      const body = { timezone: hours!.timezone, weekly: hours!.weekly, exceptions: hours!.exceptions.map((e) => ({ ...e, holiday_code: e.holiday_code ?? null })) };
      const r = await setOpeningHours(branchId, body as never);
      if (r.status !== 200) return setError(problemDetail(r.data, t('business.error')));
      const outside = (r.data as { appointments_outside?: number | null }).appointments_outside;
      setNotice(outside === null || outside === undefined ? t('business.hours.saved_unknown') : t('business.hours.saved', { count: outside }));
      onSaved?.();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="kv-hours" data-testid="hours-editor">
      <section className="kv-panel kv-stack" aria-labelledby="weekly-title">
        <h2 id="weekly-title">{t('business.hours.weekly')}</h2>
        {DAYS.map((wd) => {
          const d = day(wd);
          const open = d.intervals.length > 0;
          return (
            <div key={wd} className="kv-hours-row" data-testid={`day-${wd}`}>
              <label className="kv-check">
                <input type="checkbox" checked={open} onChange={(e) => setDay(wd, e.target.checked ? [{ start: '09:00', end: '18:00' }] : [])} />
                <span>{t(`business.hours.day_${wd}`)}</span>
              </label>
              {open ? (
                <span className="kv-row">
                  {d.intervals.map((iv, i) => (
                    <span key={i} className="kv-row">
                      <input className="kv-select" type="time" aria-label={t('business.hours.start', { day: t(`business.hours.day_${wd}`), n: i + 1 })} value={iv.start} onChange={(e) => setDay(wd, d.intervals.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))} />
                      <input className="kv-select" type="time" aria-label={t('business.hours.end', { day: t(`business.hours.day_${wd}`), n: i + 1 })} value={iv.end} onChange={(e) => setDay(wd, d.intervals.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))} />
                      {i > 0 ? (
                        <button type="button" className="kv-link-button" onClick={() => setDay(wd, d.intervals.filter((_, j) => j !== i))}>
                          {t('business.hours.remove_interval')}
                        </button>
                      ) : null}
                    </span>
                  ))}
                  <button type="button" className="kv-link-button" onClick={() => setDay(wd, [...d.intervals, { start: '14:00', end: '18:00' }])}>
                    {t('business.hours.add_interval')}
                  </button>
                </span>
              ) : (
                <span className="kv-muted">{t('business.hours.closed')}</span>
              )}
            </div>
          );
        })}
        <p className="kv-info">{t('business.hours.timezone', { tz: hours.timezone })}</p>
      </section>
      <section className="kv-panel kv-stack" aria-labelledby="ex-title">
        <h2 id="ex-title">{t('business.hours.exceptions')}</h2>
        <ul className="kv-plain kv-stack">
          {hours.exceptions.map((e) => (
            <li key={e.date} className="kv-device" data-testid="exception">
              <span className="kv-badge" data-status={e.confirmed === false ? 'pending' : 'confirmed'}>
                {fmtDay(e.date)}
              </span>
              <span className="kv-cell-text">
                <strong>{names[e.date] ?? (e.source === 'manual' ? t('business.hours.manual') : t('business.hours.holiday'))}</strong>
                <small>{e.kind === 'closed' ? t('business.hours.closed') : e.intervals.map((i) => `${i.start}–${i.end}`).join(', ')}</small>
              </span>
              {e.confirmed === false ? (
                <button type="button" className="kv-link-button" onClick={() => setException(e.date, { confirmed: true })}>
                  {t('business.hours.confirm_holiday')}
                </button>
              ) : null}
              <button type="button" className="kv-link-button" onClick={() => setException(e.date, null)}>
                {t('business.hours.ignore')}
              </button>
            </li>
          ))}
        </ul>
        <div className="kv-row">
          <input className="kv-select" type="date" aria-label={t('business.hours.new_date')} value={newDate} onChange={(e) => setNewDate(e.target.value)} />
          <button type="button" className="kv-link-button" disabled={!newDate || hours.exceptions.some((e) => e.date === newDate)} onClick={() => (setHours({ ...hours, exceptions: [...hours.exceptions, { date: newDate, kind: 'closed' as const, intervals: [], source: 'manual' as const, confirmed: true }].sort((a, b) => a.date.localeCompare(b.date)) }), setNewDate(''))}>
            {t('business.hours.add_exception')}
          </button>
        </div>
      </section>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <Button type="button" loading={busy} onClick={() => void save()}>
        {t('business.hours.save')}
      </Button>
    </div>
  );
}
