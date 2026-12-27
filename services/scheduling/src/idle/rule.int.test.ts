import { afterAll, beforeAll, expect, it } from 'vitest';
import { readAuditOutbox } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { ownerCaller, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { NOW, seedWaitlist, startWaitlistEnv, type WaitlistSeed } from '../__tests__/waitlist-seed.ts';
import { currentIdleLimits, listIdleLimits, saveIdleLimits, type AdminCaller } from './limits.ts';
import { getIdleRule, saveIdleRule, type IdleRuleDeps, type IdleRulePatch } from './rule.ts';

/** T028 e T051 (spec 014, US4; REQ-FIL-030/031/034, PEN-18, D61): versões da regra e limites que a Gestão define. */
let env: SchedulingEnv;
beforeAll(async () => {
  env = await startWaitlistEnv();
}, 180_000);
afterAll(() => env?.stop());

const deps = (s: WaitlistSeed, over: Partial<IdleRuleDeps> = {}): IdleRuleDeps => ({ tenant: s.deps.tenant, platform: env.spaces.platform, ports: env.ports, now: () => NOW, ...over });
const save = (s: WaitlistSeed, patch: IdleRulePatch) => saveIdleRule(deps(s), ownerCaller(s.tenantId), s.businessId, patch);
const INITIAL = { discount_bps_max: 5000, lead_min_hours: 2, lead_max_hours: 48, max_offers_per_consumer_week: 2, eligible_since_days_max: 180 };
const admin = (): AdminCaller => ({ accountId: newId(), profile: 'growth', ip: '127.0.0.1', requestId: newId(), correlationId: newId() });

it('começa sem regra, com os limites iniciais; a primeira gravação usa os limites no que não veio', async () => {
  const s = await seedWaitlist(env);
  expect(await getIdleRule(deps(s), s.tenantId, s.businessId)).toEqual({ business_id: s.businessId, allowed: true, rule: null, limits: INITIAL, idle_fee_bps: null });
  const first = await save(s, { enabled: true, discount_bps: 2000, weekdays: [2, 3, 4] });
  expect(first.rule).toEqual({
    version: 1, valid_from: NOW.toISOString(), enabled: true, service_ids: [], professional_ids: [], weekdays: [2, 3, 4], time_windows: [], lead_min_hours: 2, lead_max_hours: 48, discount_bps: 2000, eligible_since_days: 180, max_offers_per_consumer_week: 2,
  });
  // Cada gravação é uma versão nova; o que não vier continua como estava.
  expect((await save(s, { enabled: false })).rule).toMatchObject({ version: 2, enabled: false, discount_bps: 2000, weekdays: [2, 3, 4] });
  expect(await s.deps.tenant.selectFrom('scheduling_idle_rule_version').select('number').orderBy('number').execute()).toEqual([{ number: 1 }, { number: 2 }]);

  const audit = await readAuditOutbox(s.deps.tenant, 'scheduling');
  expect(audit.map((r) => [r.action, r.details])).toEqual([
    ['scheduling.idle_rule.update', { version: 1, enabled: true, discount_bps: 2000 }],
    ['scheduling.idle_rule.update', { version: 2, enabled: false, discount_bps: 2000 }],
  ]);
  const events = await s.deps.tenant.selectFrom('scheduling_outbox').select('event_type').where('event_type', '=', 'scheduling.idle_rule.changed.v1').execute();
  expect(events).toHaveLength(2);
});

it('fora dos limites da plataforma recusa e diz o campo; ligar sem desconto também', async () => {
  const s = await seedWaitlist(env);
  for (const [field, value] of [['discount_bps', 5001], ['lead_min_hours', 1], ['lead_max_hours', 49], ['eligible_since_days', 181], ['max_offers_per_consumer_week', 3]] as const) {
    await expect(save(s, { enabled: true, discount_bps: 2000, [field]: value })).rejects.toMatchObject({ code: 'idle.exceeds_platform_limits', status: 422, errors: [{ pointer: `/body/${field}` }] });
  }
  await expect(save(s, { enabled: true })).rejects.toMatchObject({ status: 422, errors: [{ pointer: '/body/discount_bps' }] });
  expect((await getIdleRule(deps(s), s.tenantId, s.businessId)).rule).toBeNull();
});

it('em saúde a regra não existe, e negócio de outro tenant não aparece', async () => {
  const [s, other] = [await seedWaitlist(env), await seedWaitlist(env)];
  await save(s, { enabled: true, discount_bps: 2000 });
  env.state.businessesByTenant.set(s.tenantId, env.state.businessesByTenant.get(s.tenantId)!.map((b) => ({ ...b, health_restrictions: true })));
  await expect(save(s, { enabled: true })).rejects.toMatchObject({ code: 'idle.not_allowed_in_health', status: 409 });
  expect(await getIdleRule(deps(s), s.tenantId, s.businessId)).toMatchObject({ allowed: false, rule: null });
  await expect(getIdleRule(deps(s), s.tenantId, other.businessId)).rejects.toMatchObject({ status: 404 });
  await expect(saveIdleRule(deps(s), ownerCaller(s.tenantId), other.businessId, { enabled: false })).rejects.toMatchObject({ status: 404 });
});

it('mostra a taxa vigente da 012; se ela não responde, a regra continua disponível', async () => {
  const s = await seedWaitlist(env);
  const withFee = (getIdleFeeBps: () => Promise<number | null>) => getIdleRule(deps(s, { ports: { ...env.ports, payments: { getIdleFeeBps } } }), s.tenantId, s.businessId);
  expect((await withFee(async () => 1000)).idle_fee_bps).toBe(1000);
  expect((await withFee(async () => Promise.reject(new Error('fora do ar')))).idle_fee_bps).toBeNull();
});

it('duas pessoas salvando juntas geram duas versões', async () => {
  const s = await seedWaitlist(env);
  await Promise.all([1000, 1500, 2000].map((discount_bps) => save(s, { enabled: true, discount_bps })));
  expect((await s.deps.tenant.selectFrom('scheduling_idle_rule_version').select('number').orderBy('number').execute()).map((r) => r.number)).toEqual([1, 2, 3]);
});

it('a Gestão muda os limites com justificativa, em versões, com um registro na trilha; a regra passa a obedecer', async () => {
  const s = await seedWaitlist(env);
  await save(s, { enabled: true, discount_bps: 5000 });
  const caller = admin();
  const saved = await saveIdleLimits(env.spaces.platform, caller, { ...INITIAL, discount_bps_max: 3000 }, 'Revisão do desconto máximo', NOW);
  expect(saved).toMatchObject({ version: 2, discount_bps_max: 3000, author_id: caller.accountId });
  expect((await listIdleLimits(env.spaces.platform)).map((v) => [v.version, v.discount_bps_max, v.author_id])).toEqual([[2, 3000, caller.accountId], [1, 5000, null]]);
  expect(await currentIdleLimits(env.spaces.platform)).toEqual(saved);
  expect(await readAuditOutbox(env.spaces.platform, 'scheduling')).toMatchObject([{ action: 'scheduling.idle_limits.update', justification: 'Revisão do desconto máximo', target: { id: '2' }, tenant_id: null }]);

  await expect(save(s, { enabled: true, discount_bps: 3001 })).rejects.toMatchObject({ code: 'idle.exceeds_platform_limits' });
  // Desligar vale sempre, mesmo com a regra antiga acima do limite novo.
  expect((await save(s, { enabled: false })).rule).toMatchObject({ enabled: false, discount_bps: 5000 });
  await Promise.all([1, 2].map(() => saveIdleLimits(env.spaces.platform, admin(), INITIAL, 'De volta aos valores iniciais', NOW)));
  expect((await currentIdleLimits(env.spaces.platform)).version).toBe(4);
});
