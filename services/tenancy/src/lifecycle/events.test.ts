import { describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { createGate, runWithTenant, stateCacheKey, type StateCache } from '@koovela/platform-tenancy';
import { domainModule } from '../index.ts';
import { STATE_EVENT_TYPES, stateCacheConsumer, stateCacheTopology } from './events.ts';
import { eventTypeFor } from './state-machine.ts';
import { ALLOWED_TRANSITIONS } from './state-machine.ts';
import type { TenantState } from '../db.ts';

// T063 — cada evento de estado do tenant invalida t:{tenant_id}:state (gating, T055).
const T = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f';
const env = (event_type: string, tenant_id: string | null = T) => createEnvelope({ event_type, data: {}, correlation_id: newId(), actor: { type: 'system', id: 't' }, tenant_id });

describe('invalidação do cache de estado', () => {
  it('assina todo evento que muda o estado (toda transição da tabela tem o seu)', () => {
    const fromTable = Object.entries(ALLOWED_TRANSITIONS).flatMap(([from, tos]) => tos.map((to) => eventTypeFor(from as TenantState, to)));
    for (const t of fromTable) if (t !== 'tenancy.tenant.provisioning_requested.v1') expect(STATE_EVENT_TYPES).toContain(t);
    expect(stateCacheTopology.bindings).toEqual([...STATE_EVENT_TYPES]);
    expect(domainModule.consumers?.map((c) => c.topology.queue)).toContain('tenancy.state-cache');
  });

  it('remove a chave do tenant do evento; o gating relê o registro na requisição seguinte', async () => {
    const data = new Map<string, string>();
    const cache: StateCache = { get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v), del: async (k) => void data.delete(k) };
    let state: 'active' | 'suspended' = 'active';
    const gate = createGate({ cache, load: async () => ({ state, lag: 0 }) });
    await runWithTenant(T, () => gate.check());
    expect(data.has(stateCacheKey(T))).toBe(true);

    state = 'suspended';
    const consumer = stateCacheConsumer((id) => cache.del(stateCacheKey(id)).then(() => undefined));
    expect(await consumer.handle(undefined as never, env('tenancy.tenant.suspended.v1'))).toBe('invalidated');
    await expect(runWithTenant(T, () => gate.check())).rejects.toMatchObject({ code: 'tenancy.tenant_suspended' });
  });

  it('ignora evento sem tenant ou que não muda estado', async () => {
    const seen: string[] = [];
    const consumer = stateCacheConsumer(async (id) => void seen.push(id));
    expect(await consumer.handle(undefined as never, env('tenancy.migration_run.completed.v1', null))).toBe('ignored');
    expect(await consumer.handle(undefined as never, env('tenancy.tenant.provisioning_requested.v1'))).toBe('ignored');
    expect(seen).toEqual([]);
  });
});
