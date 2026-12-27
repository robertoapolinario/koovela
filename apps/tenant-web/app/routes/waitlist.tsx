import { useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import { bookFromWaitlist, getWaitlistSettings, listBranchWaitlist, setWaitlistSettings, type BranchWaitlist, type StaffWaitlistEntry, type WaitlistOpening } from '@koovela/sdk/waitlist';
import { describeWaitlistWish } from '@koovela/sdk/waitlist-period';
import { Alert, Avatar, Button, EmptyState, Icon, Skeleton, Switch } from '@koovela/ui-web';
import { problemDetail, useCurrentBusiness } from '../business.ts';

const DAY_MS = 86_400_000;
/** Cartões de vaga antes de "Ver mais vagas". */
const PAGE = 6;

const dayOf = (at: Date, timeZone: string) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);
const timeOf = (iso: string, timeZone: string) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone, hour: '2-digit', minute: '2-digit' });

/** "Hoje", "Amanhã" ou "ter., 1 de dez.", no fuso da filial. */
function dayLabel(date: string, timeZone: string): string {
  if (date === dayOf(new Date(), timeZone)) return t('waitlist.staff_day_today');
  if (date === dayOf(new Date(Date.now() + DAY_MS), timeZone)) return t('waitlist.staff_day_tomorrow');
  return new Date(`${date}T12:00:00.000Z`).toLocaleDateString('pt-BR', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
}

/** "+5511988880101" → "(11) 98888-0101"; número de fora do padrão aparece como veio. */
const phoneLabel = (e164: string) => e164.replace(/^\+55(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3');

function waitingFor(queuedAt: string): string {
  const days = Math.floor((Date.now() - Date.parse(queuedAt)) / DAY_MS);
  return days < 1 ? t('waitlist.staff_today') : t('waitlist.staff_days', { count: days });
}

export function meta() {
  return [{ title: `${t('waitlist.title')} · Koovela` }];
}

/**
 * P07 · Fila de espera e encaixe (spec 014, T025; REQ-FIL-020 e 021; Figma 220:14718): quem está na fila da filial,
 * as vagas dos próximos 7 dias com o melhor encaixe e o interruptor da oferta automática.
 */
export default function WaitlistStaff() {
  const { business, branches } = useCurrentBusiness();
  const businessId = business?.business_id;
  const id = useId();
  const [branchId, setBranchId] = useState('');
  const [date, setDate] = useState('');
  const [queue, setQueue] = useState<BranchWaitlist | null>(null);
  const [autoOffer, setAutoOffer] = useState<boolean | null>(null);
  const [notice, setNotice] = useState<{ readonly tone: 'success' | 'error'; readonly text: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!branchId && branches[0]?.branch_id) setBranchId(branches[0].branch_id);
  }, [branches, branchId]);

  const load = useCallback(async () => {
    if (!branchId) return;
    const r = await listBranchWaitlist({ branch_id: branchId, ...(date ? { date } : {}) }).catch(() => undefined);
    setFailed(r?.status !== 200);
    setQueue(r?.status === 200 ? r.data : null);
  }, [branchId, date]);
  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!businessId) return;
    void getWaitlistSettings({ business_id: businessId })
      .then((r) => {
        if (r.status === 200) setAutoOffer(r.data.auto_offer_enabled);
      })
      .catch(() => undefined);
  }, [businessId]);

  async function changeAutoOffer(auto_offer_enabled: boolean) {
    if (!businessId) return;
    setNotice(null);
    const r = await setWaitlistSettings({ business_id: businessId, auto_offer_enabled }).catch(() => undefined);
    if (r?.status === 200) setAutoOffer(r.data.auto_offer_enabled);
    else setNotice({ tone: 'error', text: problemDetail(r?.data, t('waitlist.staff_settings_failed')) });
  }

  async function book(entry: StaffWaitlistEntry, opening: WaitlistOpening, start: string, slot: string) {
    setBusy(true);
    setNotice(null);
    const r = await bookFromWaitlist(entry.entry_id, { start, professional_id: opening.professional_id }, { headers: { 'Idempotency-Key': crypto.randomUUID() } }).catch(() => undefined);
    setNotice(r?.status === 201 ? { tone: 'success', text: t('waitlist.staff_booked', { name: entry.consumer_name, slot }) } : { tone: 'error', text: problemDetail(r?.data, t('waitlist.failed')) });
    // Também depois de recusado: o horário ou a pessoa pode já ter saído da lista.
    await load();
    setBusy(false);
  }

  const fits = new Set(queue?.openings.flatMap((o) => o.entry_ids));
  return (
    <section className="kv-stack kv-waitlist-staff" data-screen-code="P07">
      <div>
        <h1>{t('appointments.agenda_title')}</h1>
        {queue ? (
          <p className="kv-muted">
            {t('waitlist.staff_people', { count: queue.waiting_count })} · {t('waitlist.staff_openings', { count: queue.openings.length })}
          </p>
        ) : null}
      </div>
      <nav className="kv-tabs" aria-label={t('waitlist.staff_tabs')}>
        <Link to="/agenda" className="kv-tab">{t('waitlist.staff_tab_agenda')}</Link>
        <Link to="/series" className="kv-tab">{t('waitlist.staff_tab_series')}</Link>
        <Link to="/waitlist" className="kv-tab kv-tab-active" aria-current="page">
          {t('waitlist.title')}
        </Link>
      </nav>
      {notice ? <Alert tone={notice.tone} title={notice.text} /> : null}
      {autoOffer === null ? null : (
        <div className="kv-panel kv-split">
          <div>
            <label htmlFor={`${id}-auto`}>
              <strong>{t('waitlist.staff_auto')}</strong>
            </label>
            <p id={`${id}-hint`} className="kv-muted">
              {t('waitlist.staff_auto_hint')}
            </p>
          </div>
          <Switch id={`${id}-auto`} aria-describedby={`${id}-hint`} checked={autoOffer} onCheckedChange={(on) => void changeAutoOffer(on)} />
        </div>
      )}
      <div className="kv-row">
        <label className="kv-field">
          <span>{t('waitlist.staff_branch')}</span>
          <select className="kv-select" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            {branches.map((b) => (
              <option key={b.branch_id} value={b.branch_id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label className="kv-field">
          <span>{t('waitlist.staff_date')}</span>
          <input type="date" className="kv-input" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>

      {failed ? (
        <Alert tone="error" title={t('waitlist.staff_load_failed')} />
      ) : !queue ? (
        <Skeleton shape="card" />
      ) : queue.entries.length === 0 ? (
        <EmptyState title={t('waitlist.title')}>{t('waitlist.staff_empty')}</EmptyState>
      ) : (
        <div className="kv-waitlist-board">
          <div className="kv-stack">
            <div className="kv-table-wrap" role="region" aria-label={t('waitlist.title')} tabIndex={0}>
              <table className="kv-table">
                <thead>
                  <tr>
                    <th scope="col">{t('waitlist.staff_client')}</th>
                    <th scope="col">{t('waitlist.staff_service')}</th>
                    <th scope="col">{t('waitlist.staff_wish')}</th>
                    <th scope="col">{t('waitlist.staff_since')}</th>
                    <th scope="col">{t('waitlist.staff_fit')}</th>
                  </tr>
                </thead>
                <tbody>
                  {queue.entries.map((e) => (
                    <tr key={e.entry_id} data-testid="p07-entry">
                      <td>
                        <Avatar name={e.consumer_name} />
                        <span>
                          <strong>{e.consumer_name}</strong>
                          {e.consumer_phone ? (
                            <a className="kv-muted" href={`tel:${e.consumer_phone}`}>
                              {phoneLabel(e.consumer_phone)}
                            </a>
                          ) : null}
                        </span>
                      </td>
                      <td>{e.item_name}</td>
                      <td>{describeWaitlistWish(e, t)}</td>
                      <td>{waitingFor(e.queued_at)}</td>
                      <td>
                        {fits.has(e.entry_id) ? (
                          <span className="kv-badge" data-status="confirmed">
                            {t('waitlist.staff_compatible')}
                          </span>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {queue.waiting_count > queue.entries.length ? <p className="kv-muted">{t('waitlist.staff_limit', { count: queue.entries.length })}</p> : null}
          </div>
          <div className="kv-stack">
            <h2>{t('waitlist.staff_openings_title')}</h2>
            {queue.openings.length === 0 ? <p className="kv-muted">{t('waitlist.staff_no_openings')}</p> : null}
            {queue.openings.slice(0, shown).map((o) => (
              <Opening key={`${o.starts[0]}-${o.professional_id}`} opening={o} queue={queue} busy={busy} onBook={book} />
            ))}
            {queue.openings.length > shown ? (
              <Button type="button" variant="secondary" onClick={() => setShown((n) => n + PAGE)}>
                {t('waitlist.staff_more')}
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}

interface OpeningProps {
  readonly opening: WaitlistOpening;
  readonly queue: BranchWaitlist;
  readonly busy: boolean;
  readonly onBook: (entry: StaffWaitlistEntry, opening: WaitlistOpening, start: string, slot: string) => Promise<void>;
}

/** Vaga de um profissional num dia: sem escolha a fazer, o cartão é o do quadro; com mais de um horário ou pessoa, escolhe-se antes. */
function Opening({ opening, queue, busy, onBook }: OpeningProps) {
  const people = queue.entries.filter((e) => opening.entry_ids.includes(e.entry_id));
  const [start, setStart] = useState(opening.starts[0] ?? '');
  const [entryId, setEntryId] = useState(people[0]?.entry_id ?? '');
  const chosenStart = opening.starts.includes(start) ? start : (opening.starts[0] ?? '');
  const chosen = people.find((p) => p.entry_id === entryId) ?? people[0];
  if (!chosen) return null;
  const slot = t('waitlist.staff_slot', { day: dayLabel(opening.date, queue.timezone), time: timeOf(chosenStart, queue.timezone) });
  return (
    <article className="kv-panel kv-stack" data-testid="p07-opening">
      <div className="kv-split">
        <h3>{slot}</h3>
        <span className="kv-muted">{opening.professional_name}</span>
      </div>
      <p className="kv-waitlist-best">
        <Icon name="sparkle" />
        {t('waitlist.staff_best', { name: people[0]?.consumer_name })}
      </p>
      {opening.starts.length > 1 ? (
        <label className="kv-field">
          <span>{t('waitlist.staff_choose_time')}</span>
          <select className="kv-select" value={chosenStart} onChange={(e) => setStart(e.target.value)}>
            {opening.starts.map((s) => (
              <option key={s} value={s}>
                {timeOf(s, queue.timezone)}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {people.length > 1 ? (
        <label className="kv-field">
          <span>{t('waitlist.staff_choose_client')}</span>
          <select className="kv-select" value={chosen.entry_id} onChange={(e) => setEntryId(e.target.value)}>
            {people.map((p) => (
              <option key={p.entry_id} value={p.entry_id}>
                {t('waitlist.entry', { item: p.consumer_name, business: p.item_name })}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <Button type="button" variant="dark" disabled={busy} aria-label={t('waitlist.staff_book_named', { name: chosen.consumer_name, slot })} onClick={() => void onBook(chosen, opening, chosenStart, slot)}>
        {t('waitlist.staff_book')}
      </Button>
    </article>
  );
}
