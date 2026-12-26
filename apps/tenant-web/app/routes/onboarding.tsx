import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { checkSlug, createBranch, getOnboardingProgress, listVerticals, lookupCep, startOnboarding } from '@koovela/sdk/business';
import { createService, listServices, listSuggestions, type ServiceView, type SuggestionView } from '@koovela/sdk/catalog';
import { switchTenant } from '@koovela/sdk/identity';
import { HoursEditor } from '../components/HoursEditor.tsx';
import { BranchAddressFields, buildBranchAddressPayload, EMPTY_BRANCH_ADDRESS, isManualGeocodeError } from '../components/BranchAddressFields.tsx';
import { problemDetail, useCurrentBusiness } from '../business.ts';

/**
 * Onboarding O01–O05 (Figma 9:2, 9:105, 9:212, 9:324, 9:462; spec 005 US1/US2, T028/T034):
 *   - O01: nome do negócio, área e categoria (vertical), como trabalha e o endereço (só no autônomo);
 *   - espera do provisionamento ("preparando sua conta", consulta a cada 3 s; depois de 2 min segue em
 *     segundo plano e avisa por e-mail); troca para o tenant novo quando fica pronto;
 *   - O02: unidades (só no caminho com equipe ou mais de uma unidade);
 *   - O03 (serviços, spec 006) e O05 (recebimento e nota fiscal, specs 012/017) são passos encadeados;
 *   - O04: horário de funcionamento (e a equipe, spec 007).
 * No caminho do autônomo, as palavras "filial", "colaborador" e "comissão" não aparecem (SC-001).
 */
export const meta = () => [{ title: `${t('business.onboarding.title')} · Koovela` }];

type Path = 'solo' | 'network';
type Vertical = { vertical_code: string; cluster: string; category: string; customer_label: string };
type Progress = { tenant_id: string; tenant_state: 'provisioning' | 'active' | 'provisioning_failed'; path: Path; current_step: string; continues_in_background: boolean };
const STEPS = ['o01', 'o02', 'o03', 'o04', 'o05'] as const;
const POLL_MS = 3000;
const idemKey = () => `onb-${crypto.randomUUID()}`;

function Steps({ current, path }: { readonly current: string; readonly path: Path | undefined }) {
  const visible = STEPS.filter((s) => !(path === 'solo' && s === 'o02'));
  return (
    <ol className="kv-steps" aria-label={t('business.onboarding.steps_label')}>
      {visible.map((s, i) => (
        <li key={s} aria-current={s === current ? 'step' : undefined} data-done={visible.indexOf(current as (typeof STEPS)[number]) > i || undefined}>
          <span className="kv-step-n">{i + 1}</span>
          {t(`business.onboarding.step_${s}${path === 'solo' && s === 'o04' ? '_solo' : ''}`)}
        </li>
      ))}
    </ol>
  );
}

function AccountAndBusiness({ onStarted }: { readonly onStarted: (p: Progress) => void }) {
  const [verticals, setVerticals] = useState<Vertical[]>([]);
  const [name, setName] = useState('');
  const [cluster, setCluster] = useState<'A' | 'B'>('A');
  const [vertical, setVertical] = useState('');
  const [path, setPath] = useState<Path>();
  const [slug, setSlug] = useState('');
  const [slugState, setSlugState] = useState<{ available: boolean; suggestions: string[] }>();
  const [cep, setCep] = useState('');
  const [addr, setAddr] = useState({ street: '', number: '', neighborhood: '', city: '', state: '' });
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const key = useRef(idemKey());

  useEffect(() => {
    void listVerticals().then((r) => r.status === 200 && setVerticals(r.data.items as Vertical[]));
  }, []);
  useEffect(() => {
    if (slug.length < 3) return setSlugState(undefined);
    const h = setTimeout(() => void checkSlug({ slug }).then((r) => r.status === 200 && setSlugState({ available: r.data.available, suggestions: r.data.suggestions ?? [] })), 400);
    return () => clearTimeout(h);
  }, [slug]);
  async function fillCep(v: string) {
    setCep(v);
    const digits = v.replace(/\D/g, '');
    if (digits.length !== 8) return;
    const r = await lookupCep(digits);
    if (r.status === 200) setAddr((a) => ({ ...a, street: r.data.street ?? '', neighborhood: r.data.neighborhood ?? '', city: r.data.city, state: r.data.state }));
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!path || !vertical) return;
    setBusy(true);
    setError(undefined);
    try {
      const body = {
        path,
        business_name: name.trim(),
        vertical_code: vertical,
        ...(slug ? { slug } : {}),
        ...(path === 'solo' && cep ? { solo_location: { cep: cep.replace(/\D/g, ''), ...Object.fromEntries(Object.entries(addr).filter(([, v]) => v)), visibility: hidden ? ('neighborhood' as const) : ('full' as const) } } : {}),
      };
      const r = await startOnboarding(body as never, { headers: { 'Idempotency-Key': key.current } });
      if (r.status !== 202) return setError(problemDetail(r.data, t('business.error')));
      onStarted(r.data as unknown as Progress);
    } finally {
      setBusy(false);
    }
  }
  const options = verticals.filter((v) => v.cluster === cluster);
  return (
    <form className="kv-stack" onSubmit={submit} noValidate data-screen-code="O01">
      <p className="kv-auth-step">{t('business.onboarding.step_of', { n: 1, total: path === 'solo' ? 4 : 5 })}</p>
      <h1>{t('business.onboarding.o01_title')}</h1>
      <p className="kv-muted">{t('business.onboarding.o01_subtitle')}</p>
      <Field label={t('business.onboarding.business_name')} name="business_name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
      <fieldset className="kv-stack">
        <legend>{t('business.onboarding.area')}</legend>
        <div className="kv-chips">
          {(['A', 'B'] as const).map((c) => (
            <label key={c} className="kv-check">
              <input type="radio" name="cluster" checked={cluster === c} onChange={() => (setCluster(c), setVertical(''))} />
              <span>{t(`business.onboarding.cluster_${c}`)}</span>
            </label>
          ))}
        </div>
        <label className="kv-field">
          <span>{t('business.onboarding.category')}</span>
          <select className="kv-select" value={vertical} onChange={(e) => setVertical(e.target.value)}>
            <option value="">{t('business.onboarding.choose')}</option>
            {options.map((v) => (
              <option key={v.vertical_code} value={v.vertical_code}>
                {v.category}
              </option>
            ))}
          </select>
        </label>
        {cluster === 'B' ? <p className="kv-info">{t('business.onboarding.health_note')}</p> : null}
      </fieldset>
      <fieldset className="kv-stack">
        <legend>{t('business.onboarding.how')}</legend>
        <div className="kv-chips">
          <label className="kv-check">
            <input type="radio" name="path" checked={path === 'solo'} onChange={() => setPath('solo')} />
            <span>{t('business.onboarding.path_solo')}</span>
          </label>
          <label className="kv-check">
            <input type="radio" name="path" checked={path === 'network'} onChange={() => setPath('network')} />
            <span>{t('business.onboarding.path_network')}</span>
          </label>
        </div>
      </fieldset>
      <Field label={t('business.onboarding.slug')} name="slug" value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} aria-describedby="slug-hint" />
      <p id="slug-hint" className="kv-auth-terms" role="status">
        {slugState === undefined ? t('business.onboarding.slug_hint') : slugState.available ? t('business.onboarding.slug_ok', { slug }) : t('business.onboarding.slug_taken', { suggestions: slugState.suggestions.join(', ') })}
      </p>
      {path === 'solo' ? (
        <fieldset className="kv-stack">
          <legend>{t('business.onboarding.where')}</legend>
          <Field label={t('business.address.cep')} name="cep" inputMode="numeric" value={cep} onChange={(e) => void fillCep(e.target.value)} />
          <Field label={t('business.address.street')} name="street" value={addr.street} onChange={(e) => setAddr({ ...addr, street: e.target.value })} />
          <Field label={t('business.address.number')} name="number" value={addr.number} onChange={(e) => setAddr({ ...addr, number: e.target.value })} />
          <Field label={t('business.address.neighborhood')} name="neighborhood" value={addr.neighborhood} onChange={(e) => setAddr({ ...addr, neighborhood: e.target.value })} />
          <label className="kv-check">
            <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
            <span>{t('business.onboarding.only_neighborhood')}</span>
          </label>
        </fieldset>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      <Button type="submit" loading={busy} disabled={busy || !name.trim() || !vertical || !path || slugState?.available === false}>
        {t('business.onboarding.continue')}
      </Button>
    </form>
  );
}

function Preparing({ progress, onReady }: { readonly progress: Progress; readonly onReady: (p: Progress) => void }) {
  const [p, setP] = useState(progress);
  useEffect(() => {
    if (p.tenant_state !== 'provisioning') return;
    const h = setInterval(async () => {
      const r = await getOnboardingProgress();
      if (r.status === 200) setP(r.data as unknown as Progress);
    }, POLL_MS);
    return () => clearInterval(h);
  }, [p.tenant_state]);
  useEffect(() => {
    if (p.tenant_state === 'active') onReady(p);
  }, [p, onReady]);
  return (
    <section className="kv-stack" data-screen-code="O01-preparing" aria-live="polite">
      <h1>{t('business.onboarding.preparing')}</h1>
      <p role="status">{p.tenant_state === 'provisioning_failed' ? t('business.onboarding.failed') : p.continues_in_background ? t('business.onboarding.background') : t('business.onboarding.preparing_hint')}</p>
    </section>
  );
}

function Branches({ onDone }: { readonly onDone: () => void }) {
  const { business, branches, reload } = useCurrentBusiness();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState(EMPTY_BRANCH_ADDRESS);
  const [manualMap, setManualMap] = useState(false);
  const [error, setError] = useState<string>();
  if (!business)
    return (
      <section data-screen-code="O02">
        <p className="kv-muted">{t('business.loading')}</p>
      </section>
    );
  async function add(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    const addrPayload = buildBranchAddressPayload(address);
    const r = await createBranch({
      business_id: business!.business_id,
      name: name.trim(),
      ...(addrPayload ? { address: addrPayload } : {}),
      ...(phone ? { contact_phone: phone } : {}),
    } as never);
    if (r.status !== 201) {
      if (isManualGeocodeError(r.data)) setManualMap(true);
      return setError(problemDetail(r.data, t('business.error')));
    }
    setName('');
    setPhone('');
    setAddress(EMPTY_BRANCH_ADDRESS);
    setManualMap(false);
    await reload();
  }
  return (
    <section className="kv-stack" data-screen-code="O02">
      <h1>{t('business.onboarding.o02_title')}</h1>
      <ul className="kv-plain kv-stack">
        {branches.map((b) => (
          <li key={b.branch_id} className="kv-device">
            <strong>{b.name}</strong>
            <small className="kv-muted">{b.address_display ?? t('business.branches.no_address')}</small>
          </li>
        ))}
      </ul>
      <form className="kv-stack" onSubmit={add}>
        <Field label={t('business.branches.name')} name="name" value={name} onChange={(e) => setName(e.target.value)} />
        <BranchAddressFields value={address} onChange={setAddress} showManualMap={manualMap} />
        <Field label={t('business.branches.phone')} name="phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
        {error ? <p role="alert">{error}</p> : null}
        <Button type="submit" variant="secondary" disabled={!name.trim()}>
          {t('business.branches.add')}
        </Button>
      </form>
      <Button type="button" disabled={branches.length === 0} onClick={onDone}>
        {t('business.onboarding.continue')}
      </Button>
    </section>
  );
}

export default function Onboarding() {
  const { step = 'o01' } = useParams();
  const navigate = useNavigate();
  const [progress, setProgress] = useState<Progress>();
  const [path, setPath] = useState<Path>();
  const go = useCallback((s: string) => void navigate(`/onboarding/${s}`), [navigate]);

  useEffect(() => {
    if (step === 'o01') return;
    void getOnboardingProgress()
      .then((r) => r.status === 200 && setPath((r.data as unknown as Progress).path))
      .catch(() => undefined);
  }, [step]);

  const ready = useCallback(
    async (p: Progress) => {
      await switchTenant({ tenant_id: p.tenant_id });
      setPath(p.path);
      go(p.path === 'solo' ? 'o03' : 'o02');
    },
    [go],
  );
  const shownPath = progress?.path ?? path;
  const body = useMemo(() => {
    if (step === 'o01') return progress ? <Preparing progress={progress} onReady={(p) => void ready(p)} /> : <AccountAndBusiness onStarted={setProgress} />;
    if (step === 'o02') return <Branches onDone={() => go('o03')} />;
    if (step === 'o03') return <ServicesStep onDone={() => go('o04')} />;
    if (step === 'o04') return <HoursStep path={shownPath} onDone={() => go('o05')} />;
    return (
      <section className="kv-stack" data-screen-code="O05">
        <h1>{t('business.onboarding.o05_title')}</h1>
        <p className="kv-muted">{t('business.onboarding.o05_hint')}</p>
        <Link to="/onboarding/payee">{t('payments.payee.business_title')}</Link>
        <Button type="button" onClick={() => void navigate('/')}>
          {t('business.onboarding.finish')}
        </Button>
      </section>
    );
  }, [step, progress, ready, go, navigate, shownPath]);

  return (
    <div className="kv-onboarding">
      <aside className="kv-onboarding-side">
        <h2>{t('business.onboarding.side_title')}</h2>
        <p>{t('business.onboarding.side_hint')}</p>
        <Steps current={step} path={shownPath} />
      </aside>
      <div className="kv-onboarding-main">{body}</div>
    </div>
  );
}

function ServicesStep({ onDone }: { readonly onDone: () => void }) {
  const { business } = useCurrentBusiness();
  const [suggestions, setSuggestions] = useState<SuggestionView[]>([]);
  const [services, setServices] = useState<ServiceView[]>([]);
  const [name, setName] = useState('');
  const [duration, setDuration] = useState('45');
  const [price, setPrice] = useState('50,00');
  const [error, setError] = useState<string>();

  const load = useCallback(async (businessId: string) => {
    const [sg, sv] = await Promise.all([
      listSuggestions({ business_id: businessId }).catch(() => undefined),
      listServices({ business_id: businessId }).catch(() => undefined),
    ]);
    if (sg?.status === 200 && Array.isArray(sg.data?.items)) setSuggestions(sg.data.items);
    if (sv?.status === 200 && Array.isArray(sv.data?.items)) setServices(sv.data.items);
  }, []);

  useEffect(() => {
    if (business) void load(business.business_id);
  }, [business, load]);

  async function addService(e: React.FormEvent) {
    e.preventDefault();
    if (!business || !name.trim()) return;
    setError(undefined);
    const cents = BigInt(Math.round(Number(price.replace(',', '.')) * 100));
    const r = await createService({
      business_id: business.business_id,
      name: name.trim(),
      duration_min: Number(duration),
      price_kind: 'fixed',
      price: { amount_cents: Number(cents), currency: 'BRL' },
    } as never);
    if (r.status !== 201) return setError(problemDetail(r.data, t('business.error')));
    setName('');
    await load(business.business_id);
  }

  return (
    <section className="kv-stack" data-screen-code="O03">
      <h1>{t('catalog.onboarding_title')}</h1>
      <p className="kv-muted">{t('catalog.onboarding_subtitle')}</p>
      {business?.price_display === 'never' ? <p className="kv-info">{t('catalog.health_internal_notice')}</p> : null}
      {suggestions.length > 0 ? (
        <div className="kv-stack">
          <h2>{t('catalog.suggestions_title')}</h2>
          <div className="kv-chips">
            {suggestions.map((sg) => (
              <button
                key={sg.suggestion_id}
                type="button"
                className="kv-chip"
                onClick={() => {
                  setName(sg.name);
                  setDuration(String(sg.typical_duration_min));
                }}
              >
                {sg.name} ({t('public.duration_min', { min: sg.typical_duration_min })})
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {services.length > 0 ? (
        <ul className="kv-plain kv-stack">
          {services.map((s) => (
            <li key={s.service_id} className="kv-device">
              <strong>{s.name}</strong>
              <span className="kv-muted">{t('public.duration_min', { min: s.current_version.duration_min })}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <form className="kv-stack" onSubmit={addService}>
        <Field label={t('catalog.name')} name="service_name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <div className="kv-row">
          <Field label={t('catalog.duration')} name="service_duration" type="number" step={5} min={5} max={720} value={duration} onChange={(e) => setDuration(e.target.value)} />
          <Field label={t('catalog.price')} name="service_price" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
        </div>
        {error ? <p role="alert">{error}</p> : null}
        <Button type="submit" variant="secondary" disabled={!name.trim() || !business}>
          {t('catalog.new_service')}
        </Button>
      </form>
      <Button type="button" onClick={onDone}>
        {t('business.onboarding.continue')}
      </Button>
    </section>
  );
}

function HoursStep({ path, onDone }: { readonly path: Path | undefined; readonly onDone: () => void }) {
  const { branches } = useCurrentBusiness();
  const first = branches[0];
  return (
    <section className="kv-stack" data-screen-code="O04">
      <h1>{t(path === 'solo' ? 'business.onboarding.o04_title_solo' : 'business.onboarding.o04_title')}</h1>
      {path === 'network' ? (
        <p className="kv-info">
          {t('workforce.onboarding_network_hint')} {t('workforce.onboarding_no_overlaps')}
        </p>
      ) : null}
      {first ? <HoursEditor branchId={first.branch_id} /> : <p className="kv-muted">{t('business.loading')}</p>}
      <Button type="button" variant="secondary" onClick={onDone}>
        {t('business.onboarding.continue')}
      </Button>
    </section>
  );
}
