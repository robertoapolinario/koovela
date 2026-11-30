import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startBusinessEnv, ownerOf, type BusinessEnv } from '../__tests__/business-env.ts';
import { createBusiness } from '../business/business.ts';
import { countVisit, flushVisits, pageVisits, type Counter } from './visits.ts';

// T045 — contadores por (negócio, filial, origem, dia), job de gravação em `tenancy_page_visit_daily`
// (`data-model.md` `tenancy_page_visit_daily.source`) e chave com o tenant como prefixo (REQ-NEG-045, SC-006).
let env: BusinessEnv;
let tenant: string;
beforeAll(async () => {
  env = await startBusinessEnv();
  tenant = await env.provision();
}, 300_000);
afterAll(async () => env?.stop());

function memCounter(): Counter & { keys(): string[] } {
  const m = new Map<string, number>();
  return {
    incr: async (k) => m.set(k, (m.get(k) ?? 0) + 1),
    expire: async () => 1,
    scanKeys: async (p) => [...m.keys()].filter((k) => new RegExp(`^${p.replace(/\*/g, '.*')}$`).test(k)),
    getdel: async (k) => {
      const v = m.get(k);
      m.delete(k);
      return v === undefined ? null : String(v);
    },
    keys: () => [...m.keys()],
  };
}

describe('visitas da página pública', () => {
  it('conta por origem e grava no dia; rodar de novo não soma duas vezes', async () => {
    const b = await createBusiness({ platform: env.spaces.platform, tenant: env.spaces.tenant(tenant) }, ownerOf(tenant), { name: 'Visitas Bela', verticalCode: 'nails' });
    const counter = memCounter();
    const at = new Date('2026-11-30T15:00:00Z');
    for (const source of ['qr', 'qr', 'link', 'direct'] as const) await countVisit(counter, tenant, { businessId: b.business_id, source, at });
    expect(counter.keys().every((k) => k.startsWith(`t:${tenant}:visits:`))).toBe(true);
    expect(await flushVisits(counter, env.spaces)).toBe(4);
    expect(await flushVisits(counter, env.spaces)).toBe(0);
    await countVisit(counter, tenant, { businessId: b.business_id, source: 'qr', at });
    await flushVisits(counter, env.spaces);
    const r = await pageVisits(env.spaces.tenant(tenant), b.business_id, '2026-11-30', '2026-11-30');
    expect(r.items.sort((a, c) => a.source.localeCompare(c.source))).toEqual([
      { date: '2026-11-30', branch_id: null, source: 'direct', visits: 1 },
      { date: '2026-11-30', branch_id: null, source: 'link', visits: 1 },
      { date: '2026-11-30', branch_id: null, source: 'qr', visits: 3 },
    ]);
  });
});
