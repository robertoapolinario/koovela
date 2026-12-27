import { randomUUID } from 'node:crypto';
import { runBookingExtras, SmokeSkip } from './smoke-steps-010-013.ts';
import { generateTotp } from './smoke-totp.ts';

export type SmokeEnv = 'local' | 'dev';

export interface SmokeTargets {
  readonly env: SmokeEnv;
  readonly apiUrl: string;
  readonly publicUrl: string;
  readonly appUrl: string;
  readonly painelUrl: string;
  readonly adminUrl: string;
  readonly mailpitUrl?: string | undefined;
}

export interface SmokeStaffCredentials {
  readonly email: string;
  readonly password: string;
  readonly totpSecret?: string | undefined;
  readonly displayName?: string | undefined;
}

export interface SmokeStepResult {
  readonly spec: string;
  readonly name: string;
  readonly status: 'pass' | 'fail' | 'skip';
  readonly durationMs: number;
  readonly detail: string;
}

export interface SmokeArtifacts {
  readonly tenantId?: string | undefined;
  readonly businessId?: string | undefined;
  readonly slug?: string | undefined;
  readonly branchId?: string | undefined;
  readonly serviceId?: string | undefined;
  readonly professionalId?: string | undefined;
  readonly appointmentId?: string | undefined;
  readonly manualGeoFallbackUsed?: boolean | undefined;
}

export interface SmokeReport {
  readonly env: SmokeEnv;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly correlationId: string;
  readonly ok: boolean;
  readonly steps: readonly SmokeStepResult[];
  readonly artifacts: SmokeArtifacts;
}

export interface BrowserCheckInput {
  readonly targets: SmokeTargets;
  readonly slug: string;
}

export interface SmokeDeps {
  readonly targets: SmokeTargets;
  readonly staff: SmokeStaffCredentials;
  readonly consumerPhone: string;
  /** Token do Turnstile nos pedidos de código; o padrão é o de teste da Cloudflare, aceito só pelo segredo de teste. */
  readonly turnstileToken?: string | undefined;
  /** Registra uma falta de verdade, com espera de cerca de 10 minutos (spec 010). */
  readonly withNoShow?: boolean | undefined;
  /** Segredo do provedor de pagamento simulado, para aprovar o recebedor sintético (spec 012). */
  readonly pspWebhookSecret?: string | undefined;
  readonly slugPrefix?: string | undefined;
  readonly runBrowser?: boolean | undefined;
  readonly fetchFn?: typeof fetch | undefined;
  readonly readConfirmToken?: ((email: string) => Promise<string>) | undefined;
  readonly readOtpCode?: ((phone: string) => Promise<string>) | undefined;
  readonly onStaffBootstrapped?: ((creds: Required<Pick<SmokeStaffCredentials, 'email' | 'password' | 'totpSecret'>>) => Promise<void> | void) | undefined;
  readonly checkBrowser?: ((input: BrowserCheckInput) => Promise<{ ok: boolean; detail: string; skipped?: boolean }>) | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
  readonly now?: (() => Date) | undefined;
  readonly totpCode?: ((secret: string, atMs: number) => string) | undefined;
}

export function defaultTargets(env: SmokeEnv, httpPort = '80'): SmokeTargets {
  if (env === 'dev') {
    return {
      env,
      apiUrl: 'https://api-dev.koovela.com',
      publicUrl: 'https://dev.koovela.com',
      appUrl: 'https://app-dev.koovela.com',
      painelUrl: 'https://painel-dev.koovela.com',
      adminUrl: 'https://admin-dev.koovela.com',
    };
  }
  const suffix = httpPort === '80' ? '' : `:${httpPort}`;
  return {
    env,
    apiUrl: `http://api.koovela.localhost${suffix}`,
    publicUrl: `http://koovela.localhost${suffix}`,
    appUrl: `http://app.koovela.localhost${suffix}`,
    painelUrl: `http://painel.koovela.localhost${suffix}`,
    adminUrl: `http://admin.koovela.localhost${suffix}`,
    mailpitUrl: `http://mail.koovela.localhost${suffix}`,
  };
}

class SmokeStepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SmokeStepError';
  }
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

function formatProblem(status: number, data: unknown): string {
  const d = asObj(data);
  const code = typeof d.code === 'string' ? d.code : undefined;
  const detail = typeof d.detail === 'string' ? d.detail : undefined;
  return [String(status), code, detail].filter(Boolean).join(' · ');
}

function localDateIso(d: Date, addDays = 0, timeZone = 'America/Sao_Paulo'): string {
  const shifted = new Date(d.getTime() + addDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(shifted);
}

/** Token público de teste da Cloudflare: https://developers.cloudflare.com/turnstile/troubleshooting/testing/ */
const TURNSTILE_TEST_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

const REQUIRED_FLAGS = ['tenancy.business_onboarding', 'catalog.enabled', 'workforce.enabled', 'scheduling.engine', 'scheduling.appointments'] as const;

export async function runSmokeSuite(deps: SmokeDeps): Promise<SmokeReport> {
  const fetchFn = deps.fetchFn ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = deps.now ?? (() => new Date());
  const totpCode = deps.totpCode ?? ((s: string, atMs: number) => generateTotp(s, atMs));
  const started = now();
  const correlationId = randomUUID();
  const steps: SmokeStepResult[] = [];
  let artifacts: SmokeArtifacts = {};

  async function req(
    pathOrUrl: string,
    init: { method?: string; token?: string; body?: unknown; idemKey?: string; headers?: Record<string, string>; rawBody?: string } = {},
  ): Promise<{ status: number; data: unknown; text: string; headers: Headers }> {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${deps.targets.apiUrl}${pathOrUrl}`;
    const headers: Record<string, string> = { accept: 'application/json', 'x-correlation-id': correlationId, ...init.headers };
    const payload = init.rawBody ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined);
    if (payload !== undefined) headers['content-type'] = 'application/json';
    if (init.token) headers.authorization = `Bearer ${init.token}`;
    if (init.idemKey) headers['idempotency-key'] = init.idemKey;
    const res = await fetchFn(url, {
      method: init.method ?? (payload !== undefined ? 'POST' : 'GET'),
      headers,
      ...(payload !== undefined ? { body: payload } : {}),
      redirect: 'manual',
    });
    const text = await res.text();
    let data: unknown;
    try {
      data = text ? (JSON.parse(text) as unknown) : undefined;
    } catch {
      data = undefined;
    }
    return { status: res.status, data, text, headers: res.headers };
  }

  async function step(spec: string, name: string, fn: () => Promise<string>): Promise<boolean> {
    const t0 = Date.now();
    try {
      const detail = await fn();
      steps.push({ spec, name, status: 'pass', durationMs: Date.now() - t0, detail });
      return true;
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      steps.push({ spec, name, status: e instanceof SmokeSkip ? 'skip' : 'fail', durationMs: Date.now() - t0, detail });
      return false;
    }
  }

  const okHealth = await step('001', 'health', async () => {
    const r = await req('/v1/health');
    const body = asObj(r.data);
    if (r.status !== 200 || body.status !== 'ok') throw new SmokeStepError(`/v1/health falhou (${formatProblem(r.status, r.data)})`);
    const checks = Array.isArray(body.checks) ? body.checks.map((c) => `${String(asObj(c).name)}=${String(asObj(c).status)}`) : [];
    return checks.join(', ') || 'ok';
  });

  if (okHealth) {
    await step('001', 'web-surfaces-http', async () => {
      const urls = [deps.targets.publicUrl, deps.targets.appUrl, deps.targets.painelUrl, deps.targets.adminUrl];
      const statuses: string[] = [];
      for (const u of urls) {
        const res = await fetchFn(u, { redirect: 'manual' });
        if (res.status < 200 || res.status >= 400) throw new SmokeStepError(`${u} respondeu HTTP ${res.status}`);
        statuses.push(`${new URL(u).host}=${res.status}`);
      }
      return statuses.join(', ');
    });
  }

  await step('004', 'global-flags', async () => {
    const r = await req('/v1/flags');
    if (r.status !== 200) throw new SmokeStepError(`/v1/flags falhou (${formatProblem(r.status, r.data)})`);
    const flags = asObj(asObj(r.data).flags);
    const off = REQUIRED_FLAGS.filter((k) => flags[k] !== true);
    if (off.length > 0) throw new SmokeStepError(`Flags globais desligadas em G09: ${off.join(', ')}`);
    return `version=${String(asObj(r.data).version ?? '?')} (${REQUIRED_FLAGS.length} flags ativas)`;
  });

  let staffToken = '';
  let staffActiveTenantId: string | null = null;
  let staffTenants: readonly { tenant_id?: string; roles?: readonly string[] }[] = [];
  const captureTenants = (raw: unknown) => {
    const o = asObj(raw);
    staffActiveTenantId = typeof o.active_tenant_id === 'string' && o.active_tenant_id ? o.active_tenant_id : null;
    staffTenants = Array.isArray(o.tenants) ? (o.tenants as { tenant_id?: string; roles?: readonly string[] }[]) : [];
  };

  const okAuth = await step('003', 'staff-auth', async () => {
    if (deps.staff.totpSecret) {
      const login = await req('/v1/auth/staff/login', { body: { email: deps.staff.email, password: deps.staff.password, surface: 'pro_app' } });
      if (login.status !== 200) throw new SmokeStepError(`staff/login falhou (${formatProblem(login.status, login.data)})`);
      const ld = asObj(login.data);
      const challengeId = String(ld.mfa_challenge_id ?? '');
      if (ld.enrollment_required) {
        const enroll = await req('/v1/auth/staff/mfa/totp/enroll', { body: { mfa_challenge_id: challengeId } });
        if (enroll.status !== 200) throw new SmokeStepError(`totp/enroll falhou (${formatProblem(enroll.status, enroll.data)})`);
        const secret = String(asObj(enroll.data).secret ?? '');
        const code = totpCode(secret, now().getTime());
        const conf = await req('/v1/auth/staff/mfa/totp/confirm', { body: { mfa_challenge_id: challengeId, code } });
        if (conf.status !== 200 || typeof asObj(conf.data).access_token !== 'string') throw new SmokeStepError(`totp/confirm falhou (${formatProblem(conf.status, conf.data)})`);
        staffToken = String(asObj(conf.data).access_token);
        captureTenants(conf.data);
        await deps.onStaffBootstrapped?.({ email: deps.staff.email, password: deps.staff.password, totpSecret: secret });
        return 'login + enroll TOTP';
      }
      const code = totpCode(deps.staff.totpSecret, now().getTime());
      const mfa = await req('/v1/auth/staff/mfa', { body: { mfa_challenge_id: challengeId, method: 'totp', code } });
      if (mfa.status !== 200 || typeof asObj(mfa.data).access_token !== 'string') throw new SmokeStepError(`staff/mfa falhou (${formatProblem(mfa.status, mfa.data)})`);
      staffToken = String(asObj(mfa.data).access_token);
      captureTenants(mfa.data);
      return 'login + TOTP';
    }

    if (!deps.readConfirmToken) throw new SmokeStepError('Informe --staff-totp-secret (ou perfil salvo) ou habilite leitura de token de confirmação.');
    const su = await req('/v1/auth/staff/signup', { body: { email: deps.staff.email, display_name: deps.staff.displayName ?? 'Owner Smoke', password: deps.staff.password, turnstile_token: deps.turnstileToken ?? TURNSTILE_TEST_TOKEN } });
    if (su.status !== 202 && su.status !== 200) throw new SmokeStepError(`staff/signup falhou (${formatProblem(su.status, su.data)})`);
    const confirmToken = await deps.readConfirmToken(deps.staff.email);
    const sc = await req('/v1/auth/staff/signup/confirm', { body: { token: confirmToken, surface: 'pro_app' } });
    if (sc.status !== 200) throw new SmokeStepError(`staff/signup/confirm falhou (${formatProblem(sc.status, sc.data)})`);
    const mfaChallengeId = String(asObj(sc.data).mfa_challenge_id ?? '');
    const enroll = await req('/v1/auth/staff/mfa/totp/enroll', { body: { mfa_challenge_id: mfaChallengeId } });
    if (enroll.status !== 200) throw new SmokeStepError(`totp/enroll falhou (${formatProblem(enroll.status, enroll.data)})`);
    const secret = String(asObj(enroll.data).secret ?? '');
    const code = totpCode(secret, now().getTime());
    const conf = await req('/v1/auth/staff/mfa/totp/confirm', { body: { mfa_challenge_id: mfaChallengeId, code } });
    if (conf.status !== 200 || typeof asObj(conf.data).access_token !== 'string') throw new SmokeStepError(`totp/confirm falhou (${formatProblem(conf.status, conf.data)})`);
    staffToken = String(asObj(conf.data).access_token);
    captureTenants(conf.data);
    await deps.onStaffBootstrapped?.({ email: deps.staff.email, password: deps.staff.password, totpSecret: secret });
    return 'signup + confirm + enroll TOTP';
  });

  if (!okAuth) return finishReport(deps.targets.env, started, now(), correlationId, steps, artifacts);

  let verticalCode = 'hair_salon';
  const slug = `${deps.slugPrefix ?? 'smoke'}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  let cepAddr: { street?: string; neighborhood?: string; city?: string; state?: string } = {};
  artifacts = { ...artifacts, slug };

  const okMeta = await step('005', 'verticals-slug-cep', async () => {
    const vr = await req('/v1/verticals');
    if (vr.status !== 200) throw new SmokeStepError(`/v1/verticals falhou (${formatProblem(vr.status, vr.data)})`);
    const vItems = asObj(vr.data).items;
    if (!Array.isArray(vItems) || vItems.length === 0) throw new SmokeStepError('Nenhuma vertical disponível.');
    const preferred = vItems.find((v) => asObj(v).cluster === 'A') ?? vItems[0];
    verticalCode = String(asObj(preferred).vertical_code ?? 'hair_salon');

    const sr = await req(`/v1/slugs/availability?slug=${encodeURIComponent(slug)}`);
    if (sr.status !== 200 || asObj(sr.data).available !== true) throw new SmokeStepError(`Slug ${slug} indisponível (${formatProblem(sr.status, sr.data)})`);

    const cr = await req('/v1/cep/01310100');
    if (cr.status === 200) {
      const cd = asObj(cr.data);
      cepAddr = {
        ...(typeof cd.street === 'string' && cd.street ? { street: cd.street } : {}),
        ...(typeof cd.neighborhood === 'string' && cd.neighborhood ? { neighborhood: cd.neighborhood } : {}),
        ...(typeof cd.city === 'string' && cd.city ? { city: cd.city } : {}),
        ...(typeof cd.state === 'string' && cd.state ? { state: cd.state } : {}),
      };
    }
    return `vertical=${verticalCode}, slug=${slug}, cep=${cr.status}`;
  });

  if (!okMeta) return finishReport(deps.targets.env, started, now(), correlationId, steps, artifacts);

  let tenantId = '';
  let businessId = '';
  let tenantFlags: Record<string, unknown> = {};
  const okOnb = await step('005', 'onboarding-and-terms', async () => {
    const hasExistingTenant = Boolean(staffActiveTenantId) || staffTenants.length > 0;
    if (!hasExistingTenant) {
      const start = await req('/v1/onboarding/clients', {
        token: staffToken,
        idemKey: `smoke-onb-${randomUUID()}`,
        body: { path: 'network', business_name: `Estúdio Smoke ${slug.slice(-4)}`, vertical_code: verticalCode, slug },
      });
      if (start.status !== 202) throw new SmokeStepError(`onboarding/clients falhou (${formatProblem(start.status, start.data)})`);
      tenantId = String(asObj(start.data).tenant_id ?? '');
      if (!tenantId) throw new SmokeStepError('onboarding/clients não retornou tenant_id.');

      const deadline = Date.now() + 45_000;
      let state = String(asObj(start.data).tenant_state ?? 'provisioning');
      while (state !== 'active' && Date.now() < deadline) {
        if (state === 'provisioning_failed') throw new SmokeStepError(`Provisionamento falhou para tenant ${tenantId}`);
        await sleep(1000);
        const pr = await req('/v1/onboarding/progress', { token: staffToken });
        if (pr.status === 200) state = String(asObj(pr.data).tenant_state ?? state);
      }
      if (state !== 'active') throw new SmokeStepError(`Timeout no provisionamento do tenant ${tenantId} (último estado: ${state})`);

      const sw = await req('/v1/auth/switch-tenant', { token: staffToken, body: { tenant_id: tenantId } });
      if (sw.status !== 200 || typeof asObj(sw.data).access_token !== 'string') throw new SmokeStepError(`switch-tenant falhou (${formatProblem(sw.status, sw.data)})`);
      staffToken = String(asObj(sw.data).access_token);
    } else {
      const ownerTenant = staffTenants.find((t) => Array.isArray(t.roles) && t.roles.includes('owner')) ?? staffTenants[0];
      tenantId = staffActiveTenantId ?? String(ownerTenant?.tenant_id ?? '');
      if (!tenantId) throw new SmokeStepError('Conta staff sem tenant_id utilizável.');
      if (!staffActiveTenantId) {
        const sw = await req('/v1/auth/switch-tenant', { token: staffToken, body: { tenant_id: tenantId } });
        if (sw.status !== 200 || typeof asObj(sw.data).access_token !== 'string') throw new SmokeStepError(`switch-tenant falhou (${formatProblem(sw.status, sw.data)})`);
        staffToken = String(asObj(sw.data).access_token);
      }
    }

    const tf = await req('/v1/flags', { token: staffToken });
    if (tf.status === 200) {
      const tFlags = asObj(asObj(tf.data).flags);
      tenantFlags = tFlags;
      const off = REQUIRED_FLAGS.filter((k) => tFlags[k] !== true);
      if (off.length > 0) throw new SmokeStepError(`Flags desligadas para o tenant ${tenantId}: ${off.join(', ')}`);
    }

    const terms = await req('/v1/tenant/terms', { token: staffToken });
    if (terms.status !== 200) throw new SmokeStepError(`/v1/tenant/terms falhou (${formatProblem(terms.status, terms.data)})`);
    const tItems = Array.isArray(asObj(terms.data).items) ? (asObj(terms.data).items as unknown[]) : [];
    for (const item of tItems) {
      const ti = asObj(item);
      if (ti.accepted === false) {
        const ac = await req('/v1/tenant/terms', {
          token: staffToken,
          body: { document_type: ti.document_type, version: ti.version, document_sha256: ti.sha256 },
        });
        if (ac.status !== 201 && ac.status !== 200) throw new SmokeStepError(`Aceite de termos falhou (${formatProblem(ac.status, ac.data)})`);
      }
    }

    if (hasExistingTenant) {
      const cb = await req('/v1/tenant/businesses', {
        token: staffToken,
        body: { name: `Estúdio Smoke ${slug.slice(-4)}`, vertical_code: verticalCode, slug },
      });
      if (cb.status !== 201) throw new SmokeStepError(`createBusiness falhou (${formatProblem(cb.status, cb.data)})`);
      businessId = String(asObj(cb.data).business_id ?? '');
      if (!businessId) throw new SmokeStepError('createBusiness não retornou business_id.');
      artifacts = { ...artifacts, tenantId, businessId };
      return `tenant=${tenantId}, business=${businessId} (negócio novo em tenant existente)`;
    }

    const biz = await req('/v1/tenant/businesses', { token: staffToken });
    const bItems = Array.isArray(asObj(biz.data).items) ? (asObj(biz.data).items as unknown[]) : [];
    businessId = String(asObj(bItems[0]).business_id ?? '');
    if (!businessId) throw new SmokeStepError('Nenhum negócio retornado após onboarding.');
    artifacts = { ...artifacts, tenantId, businessId };
    return `tenant=${tenantId}, business=${businessId}`;
  });

  if (!okOnb) return finishReport(deps.targets.env, started, now(), correlationId, steps, artifacts);

  let branchId = '';
  const okBranch = await step('005', 'branch-and-hours', async () => {
    const baseAddr = { cep: '01310100', ...cepAddr, number: '1000' };
    let usedFallback = false;
    let br = await req('/v1/tenant/branches', { token: staffToken, body: { business_id: businessId, name: 'Unidade Smoke', address: baseAddr } });
    if (br.status === 422 && asObj(br.data).code === 'tenancy.geocode_manual_required') {
      usedFallback = true;
      br = await req('/v1/tenant/branches', {
        token: staffToken,
        body: { business_id: businessId, name: 'Unidade Smoke', address: { ...baseAddr, geo_point: { lat: -23.5614, lng: -46.6559 } } },
      });
    }
    if (br.status !== 201) throw new SmokeStepError(`createBranch falhou (${formatProblem(br.status, br.data)})`);
    branchId = String(asObj(br.data).branch_id ?? '');
    if (!branchId) throw new SmokeStepError('branch_id ausente na resposta.');

    if (asObj(br.data).state !== 'active') {
      const act = await req(`/v1/tenant/branches/${branchId}/state`, { token: staffToken, body: { to_state: 'active' } });
      if (act.status !== 200) throw new SmokeStepError(`Ativação da filial falhou (${formatProblem(act.status, act.data)})`);
    }

    const weekly = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, intervals: [{ start: '09:00', end: '19:00' }] }));
    const hr = await req(`/v1/tenant/branches/${branchId}/opening-hours`, {
      method: 'PUT',
      token: staffToken,
      body: { timezone: 'America/Sao_Paulo', weekly, exceptions: [] },
    });
    if (hr.status !== 200) throw new SmokeStepError(`opening-hours falhou (${formatProblem(hr.status, hr.data)})`);

    artifacts = { ...artifacts, branchId, manualGeoFallbackUsed: usedFallback };
    return `branch=${branchId}${usedFallback ? ' (geo_point fallback ok)' : ''}`;
  });

  if (!okBranch) return finishReport(deps.targets.env, started, now(), correlationId, steps, artifacts);

  let serviceId = '';
  const okCatalog = await step('006', 'catalog-service', async () => {
    const sug = await req(`/v1/tenant/catalog/suggestions?vertical_code=${encodeURIComponent(verticalCode)}`, { token: staffToken });
    if (sug.status !== 200) throw new SmokeStepError(`catalog/suggestions falhou (${formatProblem(sug.status, sug.data)})`);

    const cr = await req('/v1/tenant/catalog/services', {
      token: staffToken,
      body: {
        business_id: businessId,
        name: 'Corte Smoke',
        description: 'Serviço sintético de validação ponta a ponta',
        duration_min: 30,
        price_kind: 'fixed',
        price: { amount_cents: 8000, currency: 'BRL' },
        all_branches: true,
      },
    });
    if (cr.status !== 201) throw new SmokeStepError(`catalog/services create falhou (${formatProblem(cr.status, cr.data)})`);
    serviceId = String(asObj(cr.data).service_id ?? '');
    if (!serviceId) throw new SmokeStepError('service_id ausente.');

    const ls = await req(`/v1/tenant/catalog/services?business_id=${businessId}`, { token: staffToken });
    if (ls.status !== 200) throw new SmokeStepError(`catalog/services list falhou (${formatProblem(ls.status, ls.data)})`);
    artifacts = { ...artifacts, serviceId };
    return `service=${serviceId}`;
  });

  if (!okCatalog) return finishReport(deps.targets.env, started, now(), correlationId, steps, artifacts);

  let professionalId = '';
  const todayIso = localDateIso(now(), 0);
  const okWorkforce = await step('007', 'workforce-and-commission', async () => {
    const pr = await req('/v1/tenant/professionals', {
      token: staffToken,
      body: { business_id: businessId, display_name: 'Profissional Smoke', branch_ids: [branchId], engagement_kind: 'commissioned', start_date: todayIso },
    });
    if (pr.status !== 201) throw new SmokeStepError(`createProfessional falhou (${formatProblem(pr.status, pr.data)})`);
    professionalId = String(asObj(pr.data).professional_id ?? '');
    if (!professionalId) throw new SmokeStepError('professional_id ausente.');

    const sv = await req(`/v1/tenant/professionals/${professionalId}/services`, {
      method: 'PUT',
      token: staffToken,
      body: { items: [{ item_kind: 'service', item_id: serviceId }] },
    });
    if (sv.status !== 200) throw new SmokeStepError(`professionals/services falhou (${formatProblem(sv.status, sv.data)})`);

    const sc = await req(`/v1/tenant/professionals/${professionalId}/schedules`, {
      token: staffToken,
      body: {
        branch_id: branchId,
        valid_from: todayIso,
        intervals: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, start: '09:00', end: '18:00' })),
      },
    });
    if (sc.status !== 201) throw new SmokeStepError(`professionals/schedules falhou (${formatProblem(sc.status, sc.data)})`);

    const cs = await req('/v1/tenant/commission/settings', {
      method: 'PUT',
      token: staffToken,
      body: { business_id: businessId, base: 'full', deduct_payment_fees: false },
    });
    if (cs.status !== 200) throw new SmokeStepError(`commission/settings falhou (${formatProblem(cs.status, cs.data)})`);

    const cr = await req('/v1/tenant/commission/rules', {
      token: staffToken,
      body: { business_id: businessId, level: 'business', rate_bps: 5000 },
    });
    if (cr.status !== 200 && cr.status !== 201) throw new SmokeStepError(`commission/rules falhou (${formatProblem(cr.status, cr.data)})`);

    const sim = await req('/v1/tenant/commission/simulate', {
      token: staffToken,
      body: {
        professional_id: professionalId,
        service_id: serviceId,
        full_price: { amount_cents: 8000, currency: 'BRL' },
        discount: { amount_cents: 0, currency: 'BRL' },
      },
    });
    if (sim.status !== 200) throw new SmokeStepError(`commission/simulate falhou (${formatProblem(sim.status, sim.data)})`);
    artifacts = { ...artifacts, professionalId };
    return `pro=${professionalId}`;
  });

  if (!okWorkforce) return finishReport(deps.targets.env, started, now(), correlationId, steps, artifacts);

  const okPublish = await step('005', 'publish-and-public-storefront', async () => {
    const deadline = Date.now() + 20_000;
    let ready = false;
    let lastReqs: unknown[] = [];
    while (Date.now() < deadline) {
      const rd = await req(`/v1/tenant/businesses/${businessId}/readiness`, { token: staffToken });
      if (rd.status === 200) {
        const d = asObj(rd.data);
        if (Array.isArray(d.requirements)) lastReqs = d.requirements;
        if (d.can_publish === true) {
          ready = true;
          break;
        }
      }
      await sleep(500);
    }
    if (!ready) {
      const pending = lastReqs.filter((x) => asObj(x).blocking && asObj(x).state !== 'done').map((x) => String(asObj(x).key));
      throw new SmokeStepError(`Readiness não ficou pronta (pendentes: ${pending.join(', ') || 'desconhecido'})`);
    }

    const pb = await req(`/v1/tenant/businesses/${businessId}/publish`, { method: 'POST', token: staffToken });
    if (pb.status !== 200 || asObj(pb.data).state !== 'published') throw new SmokeStepError(`publish falhou (${formatProblem(pb.status, pb.data)})`);

    const pubRes = await req(`/v1/public/${slug}`);
    if (pubRes.status !== 200) throw new SmokeStepError(`/v1/public/${slug} respondeu ${formatProblem(pubRes.status, pubRes.data)}`);

    const syncDeadline = Date.now() + 15_000;
    let catOk = false;
    let proOk = false;
    let lastCat = '';
    let lastPro = '';
    while (Date.now() < syncDeadline) {
      if (!catOk) {
        const catRes = await req(`/v1/public/${slug}/catalog`);
        if (catRes.status === 200) catOk = true;
        else lastCat = formatProblem(catRes.status, catRes.data);
      }
      if (!proOk) {
        const proRes = await req(`/v1/public/${slug}/professionals`);
        const proItems = asObj(proRes.data).items;
        if (proRes.status === 200 && Array.isArray(proItems) && proItems.length > 0) proOk = true;
        else lastPro = proRes.status === 200 ? 'items=[]' : formatProblem(proRes.status, proRes.data);
      }
      if (catOk && proOk) break;
      await sleep(500);
    }
    if (!catOk) throw new SmokeStepError(`/v1/public/${slug}/catalog respondeu ${lastCat || 'erro'}`);
    if (!proOk) throw new SmokeStepError(`/v1/public/${slug}/professionals sem itens (${lastPro || 'erro'})`);
    return `published slug=${slug}`;
  });

  if (!okPublish) return finishReport(deps.targets.env, started, now(), correlationId, steps, artifacts);

  const tomorrowIso = localDateIso(now(), 1);
  let chosenStart = '';
  const okAvail = await step('008', 'availability', async () => {
    const av = await req(
      `/v1/public/${slug}/availability?branch_id=${branchId}&item_kind=service&item_id=${serviceId}&from=${tomorrowIso}&days=2`,
    );
    if (av.status !== 200) throw new SmokeStepError(`availability falhou (${formatProblem(av.status, av.data)})`);
    const days = Array.isArray(asObj(av.data).days) ? (asObj(av.data).days as unknown[]) : [];
    for (const day of days) {
      const starts = Array.isArray(asObj(day).starts) ? (asObj(day).starts as unknown[]) : [];
      if (starts.length > 0) {
        chosenStart = String(asObj(starts[0]).start ?? '');
        if (chosenStart) break;
      }
    }
    if (!chosenStart) throw new SmokeStepError(`Nenhum horário livre encontrado a partir de ${tomorrowIso}.`);
    return `slot=${chosenStart}`;
  });

  if (!okAvail) return finishReport(deps.targets.env, started, now(), correlationId, steps, artifacts);

  let consumerToken = '';
  const okBooking = await step('009', 'consumer-otp-and-booking-lifecycle', async () => {
    if (!deps.readOtpCode) throw new SmokeStepError('Leitor de OTP ausente para autenticar consumidor.');
    const otpReq = await req('/v1/auth/otp/request', { body: { phone: deps.consumerPhone, name: 'Consumidor Smoke', turnstile_token: deps.turnstileToken ?? TURNSTILE_TEST_TOKEN } });
    if (otpReq.status !== 202) throw new SmokeStepError(`otp/request falhou (${formatProblem(otpReq.status, otpReq.data)})`);
    const challengeId = String(asObj(otpReq.data).challenge_id ?? '');
    if (!challengeId) throw new SmokeStepError('challenge_id ausente em otp/request.');

    const code = await deps.readOtpCode(deps.consumerPhone);
    const otpVer = await req('/v1/auth/otp/verify', { body: { challenge_id: challengeId, code, surface: 'consumer_app' } });
    if (otpVer.status !== 200 || typeof asObj(otpVer.data).access_token !== 'string') {
      throw new SmokeStepError(`otp/verify falhou (${formatProblem(otpVer.status, otpVer.data)})`);
    }
    consumerToken = String(asObj(otpVer.data).access_token);

    const draft = await req(`/v1/consumer/businesses/${slug}/appointments`, {
      token: consumerToken,
      idemKey: `smoke-draft-${randomUUID()}`,
      body: { branch_id: branchId, item_kind: 'service', item_id: serviceId, professional_id: professionalId, start: chosenStart, channel: 'consumer_app' },
    });
    if (draft.status !== 201) throw new SmokeStepError(`createDraft falhou (${formatProblem(draft.status, draft.data)})`);
    const appointmentId = String(asObj(draft.data).appointment_id ?? '');
    if (!appointmentId) throw new SmokeStepError('appointment_id ausente.');

    const doubleBook = await req(`/v1/consumer/businesses/${slug}/appointments`, {
      token: consumerToken,
      idemKey: `smoke-dbl-${randomUUID()}`,
      body: { branch_id: branchId, item_kind: 'service', item_id: serviceId, professional_id: professionalId, start: chosenStart, channel: 'consumer_app' },
    });
    if (doubleBook.status !== 409) throw new SmokeStepError(`Esperava 409 em reserva dupla, recebeu ${formatProblem(doubleBook.status, doubleBook.data)}`);

    const conf = await req(`/v1/consumer/appointments/${appointmentId}/confirm`, {
      token: consumerToken,
      idemKey: `smoke-conf-${randomUUID()}`,
      body: { note: 'Smoke automatizado' },
    });
    if (conf.status !== 200 || asObj(conf.data).state !== 'CONFIRMADO') {
      throw new SmokeStepError(`confirm falhou (${formatProblem(conf.status, conf.data)})`);
    }

    const mine = await req('/v1/consumer/appointments?scope=upcoming', { token: consumerToken });
    const mineItems = Array.isArray(asObj(mine.data).items) ? (asObj(mine.data).items as unknown[]) : [];
    if (mine.status !== 200 || !mineItems.some((x) => asObj(x).appointment_id === appointmentId)) {
      throw new SmokeStepError('Agendamento confirmado não apareceu em Meus agendamentos.');
    }

    const slotDate = localDateIso(new Date(chosenStart), 0);
    const ag = await req(`/v1/tenant/agenda?branch_id=${branchId}&view=day&date=${slotDate}`, { token: staffToken });
    const agAppts = Array.isArray(asObj(ag.data).appointments) ? (asObj(ag.data).appointments as unknown[]) : [];
    if (ag.status !== 200 || !agAppts.some((x) => asObj(x).appointment_id === appointmentId)) {
      throw new SmokeStepError('Agendamento confirmado não apareceu na agenda do painel (/v1/tenant/agenda).');
    }

    const cancel = await req(`/v1/consumer/appointments/${appointmentId}/cancel`, {
      token: consumerToken,
      idemKey: `smoke-cancel-${randomUUID()}`,
      body: { reason: 'Limpeza smoke' },
    });
    if (cancel.status !== 200 || asObj(cancel.data).state !== 'CANCELADO_USUARIO') {
      throw new SmokeStepError(`cancel falhou (${formatProblem(cancel.status, cancel.data)})`);
    }

    artifacts = { ...artifacts, appointmentId };
    return `appt=${appointmentId} (RASCUNHO -> 409 dupla -> CONFIRMADO -> agenda -> CANCELADO_USUARIO)`;
  });

  if (okBooking) {
    await runBookingExtras({
      req,
      step,
      sleep,
      now,
      flags: tenantFlags,
      staffToken,
      consumerToken,
      tenantId,
      businessId,
      branchId,
      serviceId,
      professionalId,
      slug,
      fromDate: localDateIso(now(), 1),
      withNoShow: deps.withNoShow ?? false,
      pspWebhookSecret: deps.pspWebhookSecret,
    });
  }

  if (deps.runBrowser && deps.checkBrowser) {
    const t0 = Date.now();
    try {
      const b = await deps.checkBrowser({ targets: deps.targets, slug });
      steps.push({
        spec: '001-009',
        name: 'browser-e2e',
        status: b.skipped ? 'skip' : b.ok ? 'pass' : 'fail',
        durationMs: Date.now() - t0,
        detail: b.detail,
      });
    } catch (e) {
      steps.push({
        spec: '001-009',
        name: 'browser-e2e',
        status: 'fail',
        durationMs: Date.now() - t0,
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return finishReport(deps.targets.env, started, now(), correlationId, steps, artifacts);
}

function finishReport(
  env: SmokeEnv,
  started: Date,
  finished: Date,
  correlationId: string,
  steps: readonly SmokeStepResult[],
  artifacts: SmokeArtifacts,
): SmokeReport {
  return {
    env,
    startedAt: started.toISOString(),
    finishedAt: finished.toISOString(),
    durationMs: Math.max(0, finished.getTime() - started.getTime()),
    correlationId,
    ok: steps.every((s) => s.status !== 'fail'),
    steps,
    artifacts,
  };
}

export function formatSmokeMarkdown(r: SmokeReport): string {
  const rows = r.steps.map((s) => `| ${s.spec} | ${s.name} | ${s.status.toUpperCase()} | ${s.durationMs} ms | ${s.detail.replace(/\|/g, '\\|')} |`).join('\n');
  return [
    `# Smoke Happy Path (001–013) — ${r.env}`,
    '',
    `- **Resultado**: ${r.ok ? 'PASS' : 'FAIL'}`,
    `- **Correlation ID**: \`${r.correlationId}\``,
    `- **Duração**: ${r.durationMs} ms`,
    `- **Slug**: \`${r.artifacts.slug ?? '—'}\``,
    '',
    '| Spec | Etapa | Status | Duração | Detalhe |',
    '|---|---|---|---:|---|',
    rows,
    '',
  ].join('\n');
}
