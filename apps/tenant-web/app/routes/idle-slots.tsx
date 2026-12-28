import { useCallback, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import { loadServices, loadTeam } from '@koovela/sdk/names';
import { getIdleRule, saveIdleRule, type IdleRuleInput, type IdleRuleView } from '@koovela/sdk/waitlist';
import { Alert, Button, Chip, EmptyScreen, EmptyState, Icon, Skeleton } from '@koovela/ui-web';
import { problemDetail, useCurrentBusiness } from '../business.ts';
import { IdleResults } from '../components/IdleResults.tsx';

/**
 * P08 · Horário ocioso (spec 014, T031; REQ-FIL-030 a 034; Figma 220:14975, saúde 220:15298): a regra das ofertas
 * automáticas com desconto, dentro dos limites da Gestão, com a prévia do aviso, o exemplo de quanto o negócio recebe
 * e o resultado do período (T041).
 */
export const meta = () => [{ title: `${t('idle_rule.title')} · Koovela` }];

const WEEK = [1, 2, 3, 4, 5, 6, 7] as const;
const MAX_WINDOWS = 10;
type NumberKey = 'lead_min_hours' | 'lead_max_hours' | 'discount' | 'max_offers_per_consumer_week' | 'eligible_since_days';

interface Form extends Record<NumberKey, string> {
  /** Lista vazia = todos. */
  readonly services: readonly string[];
  readonly professionals: readonly string[];
  readonly weekdays: readonly number[];
  readonly windows: readonly { readonly from: string; readonly to: string }[];
}
interface Named {
  readonly id: string;
  readonly name: string;
}
interface Service extends Named {
  /** Centavos do preço fechado; nulo em "a partir de", que não entra em oferta. */
  readonly fixedPrice: bigint | null;
}

const brl = (cents: bigint) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents) / 100);
const percentOf = (bps: number) => new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(bps / 100);
const toggle = <T,>(list: readonly T[], value: T): T[] => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

/** Sem regra ainda, os campos começam nos limites da plataforma, e o desconto fica para o negócio escolher. */
function formOf({ rule, limits }: IdleRuleView): Form {
  return {
    services: rule?.service_ids ?? [],
    professionals: rule?.professional_ids ?? [],
    weekdays: rule?.weekdays.length ? rule.weekdays : WEEK,
    windows: rule?.time_windows ?? [],
    lead_min_hours: String(rule?.lead_min_hours ?? limits.lead_min_hours),
    lead_max_hours: String(rule?.lead_max_hours ?? limits.lead_max_hours),
    discount: rule ? String(rule.discount_bps / 100) : '',
    max_offers_per_consumer_week: String(rule?.max_offers_per_consumer_week ?? limits.max_offers_per_consumer_week),
    eligible_since_days: String(rule?.eligible_since_days ?? limits.eligible_since_days_max),
  };
}

const inputOf = (businessId: string, form: Form): IdleRuleInput => ({
  business_id: businessId,
  enabled: true,
  service_ids: [...form.services],
  professional_ids: [...form.professionals],
  weekdays: form.weekdays.length === WEEK.length ? [] : [...form.weekdays].sort((a, b) => a - b),
  time_windows: form.windows.map(({ from, to }) => ({ from, to })),
  lead_min_hours: Number(form.lead_min_hours),
  lead_max_hours: Number(form.lead_max_hours),
  discount_bps: Math.round(Number(form.discount) * 100),
  max_offers_per_consumer_week: Number(form.max_offers_per_consumer_week),
  eligible_since_days: Number(form.eligible_since_days),
});

type Notice = { readonly tone: 'success' | 'error'; readonly text: string };

export default function IdleSlots() {
  const { business } = useCurrentBusiness();
  const businessId = business?.business_id;
  const id = useId();
  const [view, setView] = useState<IdleRuleView | 'loading' | 'unavailable'>('loading');
  const [loadError, setLoadError] = useState<string>();
  const [form, setForm] = useState<Form>();
  const [services, setServices] = useState<readonly Service[]>([]);
  const [team, setTeam] = useState<readonly Named[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<'save' | 'off' | null>(null);

  const show = useCallback((next: IdleRuleView) => {
    setView(next);
    setForm(formOf(next));
  }, []);

  const load = useCallback(async () => {
    if (!businessId) return;
    setLoadError(undefined);
    const r = await getIdleRule({ business_id: businessId }).catch(() => undefined);
    if (r?.status === 200) return show(r.data);
    // 404: a função está desligada para este negócio.
    if ((r?.status as number | undefined) === 404) return setView('unavailable');
    setLoadError(problemDetail(r?.data, t('idle_rule.load_failed')));
  }, [businessId, show]);
  useEffect(() => {
    void load();
  }, [load]);

  const allowed = typeof view === 'object' && view.allowed;
  useEffect(() => {
    if (!businessId || !allowed) return;
    void loadServices(businessId).then((list) =>
      setServices(list.map((s) => ({ id: s.service_id, name: s.name, fixedPrice: s.current_version.price_kind === 'fixed' ? BigInt(s.current_version.price.amount_cents) : null }))),
    );
    void loadTeam(businessId).then((list) => setTeam(list.map((p) => ({ id: p.professional_id, name: p.display_name }))));
  }, [businessId, allowed]);

  async function send(kind: 'save' | 'off', input: IdleRuleInput) {
    setBusy(kind);
    setNotice(null);
    const r = await saveIdleRule(input).catch(() => undefined);
    setBusy(null);
    if (r?.status !== 200) return setNotice({ tone: 'error', text: problemDetail(r?.data, t('idle_rule.failed')) });
    show(r.data);
    setNotice({ tone: 'success', text: t(kind === 'save' ? 'idle_rule.saved' : 'idle_rule.deactivated') });
  }

  function save(e: FormEvent) {
    e.preventDefault();
    if (!businessId || !form) return;
    if (form.weekdays.length === 0) return setNotice({ tone: 'error', text: t('idle_rule.pick_day') });
    if (form.windows.some((w) => w.from >= w.to)) return setNotice({ tone: 'error', text: t('idle_rule.window_order') });
    void send('save', inputOf(businessId, form));
  }

  if (view === 'unavailable') return <EmptyScreen code="P08" title={t('nav.tenant.idle_slots')} />;
  if (business === null || loadError || typeof view !== 'object' || !form) {
    return (
      <section className="kv-stack kv-idle" data-screen-code="P08">
        <h1>{t('idle_rule.title')}</h1>
        {business === null ? <EmptyState title={t('idle_rule.no_business')} /> : loadError ? <Alert tone="error" title={loadError} /> : <Skeleton shape="card" />}
      </section>
    );
  }
  if (!view.allowed) {
    return (
      <section className="kv-stack kv-idle" data-screen-code="P08">
        <h1>{t('idle_rule.title')}</h1>
        <div className="kv-panel kv-stack kv-idle-health">
          <h2>{t('idle_rule.health_title')}</h2>
          <p>{t('idle_rule.health_body')}</p>
          <Button asChild variant="secondary">
            <Link to="/waitlist">{t('idle_rule.health_action')}</Link>
          </Button>
        </div>
      </section>
    );
  }

  const { limits, rule } = view;
  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const number = (key: NumberKey, label: string, hint: string, min: number, max: number) => (
    <div key={key} className="kv-field">
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <input id={`${id}-${key}`} type="number" inputMode="numeric" min={min} max={max} step={1} required value={form[key]} aria-describedby={`${id}-${key}-hint`} onChange={(e) => set({ [key]: e.target.value })} />
      <small id={`${id}-${key}-hint`}>{hint}</small>
    </div>
  );
  const when = [
    number('lead_min_hours', t('idle_rule.lead_min_hours'), t('idle_rule.min_hours', { value: limits.lead_min_hours }), limits.lead_min_hours, limits.lead_max_hours),
    number('lead_max_hours', t('idle_rule.lead_max_hours'), t('idle_rule.max_hours', { value: limits.lead_max_hours }), limits.lead_min_hours, limits.lead_max_hours),
    number('discount', t('idle_rule.discount'), t('idle_rule.max_percent', { value: percentOf(limits.discount_bps_max) }), 1, limits.discount_bps_max / 100),
    number('max_offers_per_consumer_week', t('idle_rule.max_offers'), t('idle_rule.max_number', { value: limits.max_offers_per_consumer_week }), 1, limits.max_offers_per_consumer_week),
  ];
  const who = number('eligible_since_days', t('idle_rule.since_days'), t('idle_rule.max_days', { value: limits.eligible_since_days_max }), 1, limits.eligible_since_days_max);
  const setWindow = (at: number, patch: Partial<Form['windows'][number]>) => set({ windows: form.windows.map((w, i) => (i === at ? { ...w, ...patch } : w)) });

  return (
    <section className="kv-stack kv-idle" data-screen-code="P08">
      <div className="kv-idle-head">
        <div>
          <h1>{t('idle_rule.title')}</h1>
          <p className="kv-muted">{t('idle_rule.subtitle')}</p>
        </div>
        <div className="kv-row">
          {rule?.enabled ? (
            <Button type="button" variant="secondary" loading={busy === 'off'} disabled={busy !== null} onClick={() => void send('off', { business_id: view.business_id, enabled: false })}>
              {t('idle_rule.deactivate')}
            </Button>
          ) : null}
          <Button type="submit" form={`${id}-rule`} loading={busy === 'save'} disabled={busy !== null}>
            {t('idle_rule.save')}
          </Button>
        </div>
      </div>
      {notice ? <Alert tone={notice.tone} title={notice.text} /> : null}
      {rule?.enabled ? null : (
        <Alert title={t('idle_rule.off')}>
          <p>{t('idle_rule.off_hint')}</p>
        </Alert>
      )}
      <IdleResults businessId={view.business_id} />
      <form id={`${id}-rule`} className="kv-idle-board" onSubmit={save}>
        <div className="kv-panel kv-stack">
          <h2>{t('idle_rule.rule')}</h2>
          <Choices legend={t('idle_rule.services')} options={services} chosen={form.services} onChange={(next) => set({ services: next })} />
          <Choices legend={t('idle_rule.professionals')} options={team} chosen={form.professionals} onChange={(next) => set({ professionals: next })} />
          <Group legend={t('idle_rule.weekdays')}>
            <div className="kv-chip-group">
              {WEEK.map((day) => (
                <Chip key={day} label={t(`idle_rule.day_${day}`)} selected={form.weekdays.includes(day)} onClick={() => set({ weekdays: toggle(form.weekdays, day) })} />
              ))}
            </div>
          </Group>
          <Group legend={t('idle_rule.windows')}>
            {form.windows.length === 0 ? <p className="kv-muted">{t('idle_rule.any_time')}</p> : null}
            {form.windows.map((w, i) => (
              <div key={i} className="kv-idle-window">
                <label className="kv-field">
                  <span>{t('idle_rule.from')}</span>
                  <input type="time" required value={w.from} onChange={(e) => setWindow(i, { from: e.target.value })} />
                </label>
                <label className="kv-field">
                  <span>{t('idle_rule.to')}</span>
                  <input type="time" required value={w.to} onChange={(e) => setWindow(i, { to: e.target.value })} />
                </label>
                <button type="button" className="kv-icon-button" aria-label={t('idle_rule.remove_window', { number: i + 1 })} onClick={() => set({ windows: form.windows.filter((_, at) => at !== i) })}>
                  <Icon name="x" />
                </button>
              </div>
            ))}
            {form.windows.length < MAX_WINDOWS ? (
              <Button type="button" variant="ghost" onClick={() => set({ windows: [...form.windows, { from: '', to: '' }] })}>
                {t('idle_rule.add_window')}
              </Button>
            ) : null}
          </Group>
          <Group legend={t('idle_rule.when')}>
            <div className="kv-idle-numbers">
              {when}
            </div>
          </Group>
          <Group legend={t('idle_rule.who')}>
            {who}
          </Group>
        </div>
        <Example form={form} services={services} team={team} businessName={business?.name ?? ''} feeBps={view.idle_fee_bps} />
      </form>
    </section>
  );
}

function Group({ legend, children }: { readonly legend: string; readonly children: ReactNode }) {
  return (
    <fieldset className="kv-idle-group">
      <legend>{legend}</legend>
      {children}
    </fieldset>
  );
}

interface ChoicesProps {
  readonly legend: string;
  readonly options: readonly Named[];
  readonly chosen: readonly string[];
  readonly onChange: (next: readonly string[]) => void;
}

/** "Todos" ou uma escolha; tirar o último volta para "Todos". */
function Choices({ legend, options, chosen, onChange }: ChoicesProps) {
  return (
    <Group legend={legend}>
      <div className="kv-chip-group">
        <Chip label={t('idle_rule.all')} selected={chosen.length === 0} onClick={() => onChange([])} />
        {options.map((o) => (
          <Chip key={o.id} label={o.name} selected={chosen.includes(o.id)} onClick={() => onChange(toggle(chosen, o.id))} />
        ))}
      </div>
    </Group>
  );
}

interface ExampleProps {
  readonly form: Form;
  readonly services: readonly Service[];
  readonly team: readonly Named[];
  readonly businessName: string;
  readonly feeBps: number | null;
}

/** Prévia do aviso e a conta de um serviço da regra, com o desconto digitado e a taxa em vigor. */
function Example({ form, services, team, businessName, feeBps }: ExampleProps) {
  const discount = Number(form.discount);
  const service = services.find((s) => s.fixedPrice !== null && (form.services.length === 0 || form.services.includes(s.id)));
  if (!service?.fixedPrice || !Number.isInteger(discount) || discount < 1 || discount > 100) return null;
  const who = team.find((p) => form.professionals.length === 0 || form.professionals.includes(p.id));
  const full = service.fixedPrice;
  const paid = (full * BigInt(100 - discount)) / 100n;
  const fee = feeBps === null ? null : (paid * BigInt(feeBps)) / 10_000n;
  const minus = (cents: bigint) => t('idle_rule.minus', { value: brl(cents) });
  return (
    <aside className="kv-stack">
      <h2>{t('idle_rule.preview')}</h2>
      <div className="kv-idle-phone">
        <p>{t('idle_rule.preview_clock')}</p>
        <div className="kv-idle-push" data-testid="p08-preview">
          <span className="kv-idle-push-icon">
            <Icon name="sparkle" />
          </span>
          <div>
            <small>{t('idle_rule.preview_from', { business: businessName })}</small>
            <p>{who ? t('idle_rule.preview_title', { name: who.name.split(' ')[0] }) : t('idle_rule.preview_title_any')}</p>
            <small>{t('idle_rule.preview_body', { item: service.name, price: brl(paid), percent: discount })}</small>
          </div>
        </div>
      </div>
      <section className="kv-idle-receive" data-testid="p08-receive" aria-labelledby="p08-receive-title">
        <h3 id="p08-receive-title">{t('idle_rule.receive')}</h3>
        <dl>
          <Row label={service.name} value={brl(full)} />
          <Row label={t('idle_rule.discount_of', { percent: discount })} value={minus(full - paid)} />
          <Row label={t('idle_rule.customer_pays')} value={brl(paid)} />
          {fee === null || feeBps === null ? null : (
            <>
              <Row label={t('idle_rule.fee', { percent: percentOf(feeBps) })} value={minus(fee)} />
              <Row label={t('idle_rule.you_receive')} value={brl(paid - fee)} strong />
            </>
          )}
        </dl>
        <small>{t(fee === null ? 'idle_rule.fee_missing' : 'idle_rule.fee_note')}</small>
      </section>
    </aside>
  );
}

function Row({ label, value, strong = false }: { readonly label: string; readonly value: string; readonly strong?: boolean }) {
  return (
    <div className="kv-split">
      <dt>{label}</dt>
      <dd>{strong ? <strong>{value}</strong> : value}</dd>
    </div>
  );
}
