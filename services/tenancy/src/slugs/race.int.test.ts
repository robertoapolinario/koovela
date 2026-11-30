import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { startBusinessEnv, type BusinessEnv } from '../__tests__/business-env.ts';
import { checkSlug, purgeOrphanReservations, reserveSlug } from './registry.ts';

// T007 — dois pedidos simultâneos do mesmo slug: exatamente um vence (data-model.md `tenancy_slug_registry.slug`).
let env: BusinessEnv;
beforeAll(async () => {
  env = await startBusinessEnv();
}, 300_000);
afterAll(async () => env?.stop());

describe('registro global de slugs', () => {
  it('corrida: 10 negócios pedindo o mesmo slug ao mesmo tempo → um vencedor, os outros recebem 409', async () => {
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => reserveSlug(env.spaces.platform, { slug: 'estudio-corrida', tenantId: newId(), businessId: newId() })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected').every((r) => (r as PromiseRejectedResult).reason.code === 'tenancy.slug_taken')).toBe(true);
    const n = await env.spaces.platform.selectFrom('tenancy_slug_registry').select('slug').where('slug', '=', 'estudio-corrida').execute();
    expect(n).toHaveLength(1);
  });

  it('ocupado, reservado e ofensivo: recusado com até 5 sugestões livres', async () => {
    expect(await checkSlug(env.spaces.platform, 'estudio-corrida')).toMatchObject({ available: false, reason: 'taken' });
    expect((await checkSlug(env.spaces.platform, 'estudio-corrida')).suggestions.length).toBeGreaterThan(0);
    expect(await checkSlug(env.spaces.platform, 'painel')).toMatchObject({ available: false, reason: 'reserved' });
    expect(await checkSlug(env.spaces.platform, 'Estúdio')).toMatchObject({ available: false, reason: 'invalid_format' });
    expect(await checkSlug(env.spaces.platform, 'estudio-livre')).toEqual({ available: true, reason: null, suggestions: [] });
  });

  it('reserva sem negócio há mais de 30 min é apagada; ativa nunca', async () => {
    await reserveSlug(env.spaces.platform, { slug: 'orfa-antiga', tenantId: newId(), businessId: newId() });
    await env.spaces.platform.updateTable('tenancy_slug_registry').set({ reserved_at: new Date(Date.now() - 31 * 60_000) }).where('slug', '=', 'orfa-antiga').execute();
    await reserveSlug(env.spaces.platform, { slug: 'ativa-antiga', tenantId: newId(), businessId: newId() });
    await env.spaces.platform.updateTable('tenancy_slug_registry').set({ state: 'active', reserved_at: new Date(Date.now() - 31 * 60_000) }).where('slug', '=', 'ativa-antiga').execute();
    expect(await purgeOrphanReservations(env.spaces)).toEqual(['orfa-antiga']);
    expect(await checkSlug(env.spaces.platform, 'ativa-antiga')).toMatchObject({ reason: 'taken' });
  });
});
