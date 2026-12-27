import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, type Envelope } from '@koovela/platform-outbox';
import { withFlag } from '@koovela/testing/with-flag';
import { seedIdle } from '../../__tests__/idle-seed.ts';
import { seedOffers } from '../../__tests__/offers-seed.ts';
import type { SchedulingEnv } from '../../__tests__/scheduling-env.ts';
import { FREE_STARTS, startWaitlistEnv } from '../../__tests__/waitlist-seed.ts';
import { idleScanJob } from '../../idle/scanner.ts';
import { offerRoundsJob, slotFreedConsumers } from '../../offers/detector.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

/**
 * T043 (spec 014): o que roda sozinho respeita as flags `scheduling.waitlist` e `scheduling.idle`. As rotas estão nos
 * testes de contrato de cada uma.
 */
let env: SchedulingEnv;
beforeAll(async () => {
  env = await startWaitlistEnv();
}, 180_000);
afterAll(() => env?.stop());

withFlag('scheduling.waitlist', [true, false], (on) => {
  it(on ? 'a vaga liberada vira oferta' : 'a vaga liberada não vira oferta, e a que já saiu ainda vence', async () => {
    const s = await seedOffers(env, 4);
    const runtime = { spaces: () => env.spaces, ports: () => env.ports, released: async (t: string) => t === s.tenantId && on, now: () => s.clock.now };
    const freed = { event_id: newId(), event_type: 'scheduling.occupation.released.v1', tenant_id: s.tenantId, correlation_id: newId(), occurred_at: s.clock.now.toISOString(), data: { professional_id: s.proId, branch_id: s.branchId, protected_start: FREE_STARTS[0], protected_end: FREE_STARTS[1] } };
    expect(await slotFreedConsumers(runtime)[0]!.handle(null, freed as unknown as Envelope)).toBe(on ? 'applied' : 'ignored');
    expect(await s.offers()).toHaveLength(on ? 3 : 0);

    // Ofertas que saíram com a função ligada: ao vencer, só a função ligada chama a próxima pessoa.
    if (!on) await s.freed();
    s.clock.now = new Date(s.clock.now.getTime() + 15 * 60_000);
    await offerRoundsJob(runtime).run(env.spaces.platform);
    expect((await s.offers()).map((o) => o.state)).toEqual([...Array<string>(3).fill('expired'), ...(on ? ['sent'] : [])]);
  });
});

withFlag('scheduling.idle', [true, false], (on) => {
  it(on ? 'a regra gera oferta de horário ocioso' : 'com a função desligada, a regra salva não gera oferta', async () => {
    const s = await seedIdle(env, 1);
    const job = idleScanJob({ spaces: () => env.spaces, ports: () => env.ports, released: async (t) => t === s.tenantId && on, waitlistOn: async () => true, now: () => s.clock.now });
    expect(await job.run(env.spaces.platform)).toBe(on ? 1 : 0);
    expect(await s.idleOffers()).toHaveLength(on ? 1 : 0);
  });
});
