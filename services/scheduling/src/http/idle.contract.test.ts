import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER, type ActorKind } from '@koovela/platform-tenancy';
import { GetIdlePlatformLimitsResponse, GetIdleRuleResponse, SaveIdleRuleBody, SetIdlePlatformLimitsBody, SetIdlePlatformLimitsResponse } from '@koovela/sdk/zod/waitlist';
import { AppError } from '@koovela/platform-errors';
import { withFlag } from '@koovela/testing/with-flag';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { AdminCaller, IdleLimitsVersion } from '../idle/limits.ts';
import type { IdleRuleView } from '../idle/rule.ts';
import { registerIdleRoutes } from './idle.ts';
import { problemHandler } from './problem.ts';
import { offerTenantsOf } from './waitlist.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

/** T026 (spec 014, US4): regra de horário ocioso (P08) e limites da plataforma (G29). */
const GW = 'gw-secret';
const id = (n: number) => `01900000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const [TENANT, STAFF, BUSINESS, SERVICE] = [1, 10, 30, 40].map(id) as [string, string, string, string];
const limits = { discount_bps_max: 5000, lead_min_hours: 2, lead_max_hours: 48, max_offers_per_consumer_week: 2, eligible_since_days_max: 180 };
const version: IdleLimitsVersion = { ...limits, version: 1, author_id: null, created_at: '2026-12-01T00:00:00.000Z' };
const view: IdleRuleView = {
  business_id: BUSINESS,
  allowed: true,
  rule: {
    version: 1, valid_from: '2026-12-01T00:00:00.000Z', enabled: true, service_ids: [SERVICE], professional_ids: [], weekdays: [2, 3, 4], time_windows: [{ from: '10:00', to: '14:00' }],
    lead_min_hours: 2, lead_max_hours: 24, discount_bps: 2000, eligible_since_days: 90, max_offers_per_consumer_week: 2,
  },
  limits,
  idle_fee_bps: null,
};

const headers = (role: string, kind: ActorKind = 'staff') => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  ...(kind === 'staff' ? { [TENANT_HEADER]: TENANT } : {}),
  [ACTOR_HEADER]: encodeActor({ kind, subject_id: STAFF, auth_time: 1, session_id: id(77), ...(kind === 'staff' ? { tenant_id: TENANT } : {}) }),
  [ROLES_HEADER]: role,
});

function build(on = true, fail?: AppError) {
  const saved: { businessId: string; patch: object }[] = [];
  const saves: { caller: AdminCaller; limits: object; justification: string }[] = [];
  const app = Fastify();
  problemHandler(app);
  registerIdleRoutes(app, {
    spaces: {} as never,
    ports: {} as never,
    gatewayToken: () => GW,
    releaseIdleOn: () => on,
    ops: {
      readRule: async () => view,
      saveRule: async (_c, businessId, patch) => {
        if (fail) throw fail;
        saved.push({ businessId, patch });
        return view;
      },
      limits: async () => [version],
      saveLimits: async (caller, l, justification) => (saves.push({ caller, limits: l, justification }), { ...l, version: 2, author_id: caller.accountId, created_at: version.created_at }),
    },
  });
  return { app, saved, saves };
}

const RULE = '/v1/tenant/idle-rule';
const LIMITS = '/v1/admin/idle-limits';
const get = (app: ReturnType<typeof build>['app'], url: string, h: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers: h });
const put = (app: ReturnType<typeof build>['app'], url: string, payload: object, h: Record<string, string> = {}) => app.inject({ method: 'PUT', url, headers: h, payload });

describe('regra do negócio (P08)', () => {
  it('getIdleRule: 200 para o Proprietário; 401 sem credencial, 403 para os outros papéis, 400 sem negócio', async () => {
    const { app } = build();
    const ok = await get(app, `${RULE}?business_id=${BUSINESS}`, headers('owner'));
    expect(ok.statusCode).toBe(200);
    expect(GetIdleRuleResponse.parse(ok.json())).toEqual(view);
    expect((await get(app, `${RULE}?business_id=${BUSINESS}`)).statusCode).toBe(401);
    for (const role of ['manager', 'receptionist', 'professional', 'support']) expect((await get(app, `${RULE}?business_id=${BUSINESS}`, headers(role))).statusCode).toBe(403);
    expect((await get(app, RULE, headers('owner'))).statusCode).toBe(400);
  });

  it('saveIdleRule: grava só o que veio, sem repetidos; 400 com dia, faixa ou campo inválido', async () => {
    const { app, saved } = build();
    const body = SaveIdleRuleBody.parse({ business_id: BUSINESS, enabled: true, weekdays: [4, 2, 2], time_windows: [{ from: '10:00', to: '14:00' }], discount_bps: 2000 });
    expect((await put(app, RULE, body, headers('owner'))).statusCode).toBe(200);
    expect(saved).toEqual([{ businessId: BUSINESS, patch: { enabled: true, weekdays: [2, 4], time_windows: [{ from: '10:00', to: '14:00' }], discount_bps: 2000 } }]);
    for (const wrong of [{ weekdays: [8] }, { time_windows: [{ from: '14:00', to: '10:00' }] }, { time_windows: [{ from: '14h', to: '15h' }] }, { discount_bps: 20.5 }, { price: 1 }]) {
      expect((await put(app, RULE, { business_id: BUSINESS, enabled: true, ...wrong }, headers('owner'))).statusCode, JSON.stringify(wrong)).toBe(400);
    }
    expect((await put(app, RULE, body, headers('manager'))).statusCode).toBe(403);
    expect(saved).toHaveLength(1);
  });

  it('acima do limite responde 422 com o campo; em saúde, 409', async () => {
    const over = build(true, new AppError('idle.exceeds_platform_limits', 422, { errors: [{ pointer: '/body/discount_bps', code: 'idle.exceeds_platform_limits', detail: 'Fora do limite da plataforma' }] }));
    const res = await put(over.app, RULE, { business_id: BUSINESS, enabled: true, discount_bps: 6000 }, headers('owner'));
    expect([res.statusCode, res.json().code, res.json().errors[0].pointer]).toEqual([422, 'idle.exceeds_platform_limits', '/body/discount_bps']);
    const health = build(true, new AppError('idle.not_allowed_in_health', 409));
    expect((await put(health.app, RULE, { business_id: BUSINESS, enabled: true }, headers('owner'))).json()).toMatchObject({ status: 409, code: 'idle.not_allowed_in_health' });
  });

  withFlag('scheduling.idle', [true, false], (on) => {
    it('a regra responde só com a função ligada', async () => {
      const { app } = build(on);
      expect((await get(app, `${RULE}?business_id=${BUSINESS}`, headers('owner'))).statusCode).toBe(on ? 200 : 404);
      expect((await put(app, RULE, { business_id: BUSINESS, enabled: false }, headers('owner'))).statusCode).toBe(on ? 200 : 404);
    });
  });
});

describe('limites da plataforma (G29)', () => {
  const body = { ...limits, discount_bps_max: 4000, justification: 'Revisão do desconto máximo' };

  it('getIdlePlatformLimits: Growth e SRE leem a versão em vigor e o histórico; equipe do negócio e outros perfis não', async () => {
    const { app } = build(false);
    for (const role of ['growth', 'sre']) {
      const res = await get(app, LIMITS, headers(role, 'platform_admin'));
      expect(res.statusCode).toBe(200);
      expect(GetIdlePlatformLimitsResponse.parse(res.json())).toEqual({ current: version, versions: [version] });
    }
    expect((await get(app, LIMITS)).statusCode).toBe(401);
    expect((await get(app, LIMITS, headers('support', 'platform_admin'))).statusCode).toBe(403);
    expect((await get(app, LIMITS, headers('growth', 'staff'))).statusCode).toBe(403);
  });

  it('setIdlePlatformLimits: exige justificativa e antecedência coerente', async () => {
    const { app, saves } = build();
    const h = headers('growth', 'platform_admin');
    const ok = await put(app, LIMITS, SetIdlePlatformLimitsBody.parse(body), h);
    expect(ok.statusCode).toBe(200);
    expect(SetIdlePlatformLimitsResponse.parse(ok.json())).toMatchObject({ version: 2, discount_bps_max: 4000, author_id: STAFF });
    expect(saves[0]).toMatchObject({ justification: 'Revisão do desconto máximo', caller: { accountId: STAFF, profile: 'growth' }, limits: { ...limits, discount_bps_max: 4000 } });
    for (const wrong of [{ justification: 'curta' }, { justification: undefined }, { lead_max_hours: 2 }, { discount_bps_max: 10_001 }, { max_offers_per_consumer_week: 0 }]) {
      expect((await put(app, LIMITS, { ...body, ...wrong }, h)).statusCode, JSON.stringify(wrong)).toBe(400);
    }
    expect((await put(app, LIMITS, body, headers('finance_ops', 'platform_admin'))).statusCode).toBe(403);
    expect(saves).toHaveLength(1);
  });
});

it('a oferta aparece onde a pessoa está na fila e onde aceitou receber, cada um com a sua liberação', async () => {
  const ops = { tenantsOf: async () => ['fila', 'ambos'], idleTenantsOf: async () => ['ambos', 'ocioso'] };
  const on = () => true;
  const off = () => false;
  expect(await offerTenantsOf(ops, { releaseWaitlistOn: on, releaseIdleOn: on }, STAFF)).toEqual(['fila', 'ambos', 'ocioso']);
  expect(await offerTenantsOf(ops, { releaseWaitlistOn: on, releaseIdleOn: off }, STAFF)).toEqual(['fila', 'ambos']);
  expect(await offerTenantsOf(ops, { releaseWaitlistOn: off, releaseIdleOn: on }, STAFF)).toEqual(['ambos', 'ocioso']);
  expect(await offerTenantsOf(ops, { releaseWaitlistOn: on }, STAFF)).toEqual(['fila', 'ambos']);
});
