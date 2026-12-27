import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { seed } from '../__tests__/series-seed.ts';
import { configurePolicy } from './configure.ts';
import { getAllowedFeeForms, setAllowedFeeForms } from './settings.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startSchedulingEnv();
});
afterAll(async () => env?.stop());

/**
 * Spec 010 (T009; H3, D55): formas de multa persistidas em `koovela_platform.scheduling_policy_fee_forms`
 * para que `core` e `workers` leiam sempre o mesmo valor; sem linha gravada, vale apenas `record_only`.
 */
describe('formas de multa permitidas persistidas no banco (T009)', () => {
  it('padrão sem linha é apenas record_only; gravação sobrevive a recarga de módulo (core/workers)', async () => {
    const initial = await getAllowedFeeForms(env.spaces.platform);
    expect(initial).toEqual({ allowed_forms: ['record_only'], updated_at: null });

    const t1 = new Date('2026-08-01T12:00:00.000Z');
    const saved = await setAllowedFeeForms(env.spaces.platform, ['record_only', 'retain_deposit', 'retain_deposit'], t1);
    expect(saved.allowed_forms).toEqual(['record_only', 'retain_deposit']);
    expect(saved.updated_at?.toISOString()).toBe(t1.toISOString());

    // Simula outro processo (`workers` ou reinício de `core`) lendo o mesmo banco global.
    vi.resetModules();
    const otherInstance = await import('./settings.ts');
    const reloaded = await otherInstance.getAllowedFeeForms(env.spaces.platform);
    expect(reloaded.allowed_forms).toEqual(['record_only', 'retain_deposit']);
    expect(reloaded.updated_at?.toISOString()).toBe(t1.toISOString());

    // Lista vazia volta para record_only.
    const t2 = new Date('2026-08-01T13:00:00.000Z');
    const reset = await setAllowedFeeForms(env.spaces.platform, [], t2);
    expect(reset.allowed_forms).toEqual(['record_only']);
    expect((await otherInstance.getAllowedFeeForms(env.spaces.platform)).allowed_forms).toEqual(['record_only']);
  });

  it('configurePolicy respeita as formas gravadas no banco global', async () => {
    const s = await seed(env, {});
    await setAllowedFeeForms(env.spaces.platform, ['record_only']);

    const base = {
      tenantId: s.tenantId,
      businessId: s.businessId,
      authorId: newId(),
      ip: '127.0.0.1',
      requestId: newId(),
      correlationId: newId(),
      isHealth: false,
      freeCancelHours: 24,
      freeRescheduleHours: 24,
      rescheduleLimit: 2,
      lateCancelFeePct: 50,
      noShowFeePct: 50,
      graceMinutes: 15,
      blockAppCancelOutsideWindow: false,
    };

    await expect(configurePolicy(s.deps.tenant, { ...base, feeForm: 'retain_deposit' }, env.spaces.platform)).rejects.toMatchObject({
      code: 'scheduling.policy_fee_form_not_allowed',
    });

    await setAllowedFeeForms(env.spaces.platform, ['record_only', 'retain_deposit']);
    const pv = await configurePolicy(s.deps.tenant, { ...base, feeForm: 'retain_deposit' }, env.spaces.platform);
    expect(pv.fee_form).toBe('retain_deposit');
  });
});
