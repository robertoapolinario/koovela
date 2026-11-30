import { fileURLToPath } from 'node:url';
import { Kysely, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyPending, db, loadDomainMigrations } from '@koovela/migrations';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import type { TenancyDb } from '../db.ts';
import { createTenant, transition } from './state-machine.ts';

// T021 contra MySQL real: transição, registro append-only e evento na outbox na mesma transação.
const SERVICES = fileURLToPath(new URL('../../../', import.meta.url));
const T = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f';
const CORR = '0190f0a1-0000-7000-8000-000000000001';
const sre = { type: 'sre' as const, id: 'sre-1' };

let mysql: StartedMySqlContainer;
let k: Kysely<TenancyDb>;
beforeAll(async () => {
  mysql = await startMysql();
  const admin = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  await sql`CREATE DATABASE koovela_platform`.execute(db(admin));
  await applyPending(admin, 'koovela_platform', (await loadDomainMigrations(SERVICES, 'tenancy')).filter((m) => m.space === 'koovela_platform'));
  k = db(admin, 'koovela_platform') as Kysely<TenancyDb>;
});
afterAll(async () => {
  await k?.destroy();
  await mysql?.stop();
});

describe('transição de estado do tenant', () => {
  it('grava a transição e o evento juntos e recusa a transição proibida', async () => {
    await createTenant(k, { tenantId: T, actor: sre, reason: 'pedido de provisionamento', correlationId: CORR, synthetic: true });
    await transition(k, { tenantId: T, to: 'active', actor: { type: 'system', id: 'tenancy' }, reason: 'provisionado', correlationId: CORR });
    await transition(k, { tenantId: T, to: 'suspended', actor: { type: 'service', id: 'billing' }, reason: 'inadimplência', correlationId: CORR, stateReason: 'billing_overdue' });
    await transition(k, { tenantId: T, to: 'archived', actor: sre, reason: 'encerramento', correlationId: CORR });
    await expect(transition(k, { tenantId: T, to: 'active', actor: sre, reason: 'x', correlationId: CORR })).rejects.toMatchObject({ code: 'tenancy.transition_not_allowed', status: 409 });

    const rows = await k.selectFrom('tenancy_tenant_state_transition').select(['from_state', 'to_state', 'actor_type']).orderBy('occurred_at').execute();
    expect(rows.map((r) => `${r.from_state ?? '—'}→${r.to_state}:${r.actor_type}`)).toEqual([
      '—→provisioning:sre',
      'provisioning→active:system',
      'active→suspended:service',
      'suspended→archived:sre',
    ]);
    const out = await k.selectFrom('tenancy_outbox').select(['event_type', 'payload', 'headers', 'exchange']).orderBy('created_at').execute();
    expect(out.map((o) => o.event_type)).toEqual([
      'tenancy.tenant.provisioning_requested.v1',
      'tenancy.tenant.provisioned.v1',
      'tenancy.tenant.suspended.v1',
      'tenancy.tenant.archived.v1',
    ]);
    const suspended = (typeof out[2]?.payload === 'string' ? JSON.parse(out[2].payload) : out[2]?.payload) as Record<string, unknown>;
    expect(suspended).toMatchObject({ tenant_id: T, actor: { type: 'system', id: 'service:billing' }, data: { from_state: 'active', state: 'suspended', reason_code: 'billing_overdue' } });
    const headers = (typeof out[2]?.headers === 'string' ? JSON.parse(out[2].headers) : out[2]?.headers) as Record<string, unknown>;
    expect(headers).toEqual({ 'x-tenant-id': T });
    expect(out.every((o) => o.exchange === 'tenancy.events')).toBe(true);
    const t = await k.selectFrom('tenancy_tenant').select(['state', 'schema_name']).executeTakeFirstOrThrow();
    expect(t).toEqual({ state: 'archived', schema_name: 't_0190f0a12b3c7d4e8f506a7b8c9d0e1f' });
  });

  it('tenant inexistente responde tenancy.tenant_not_found', async () => {
    await expect(transition(k, { tenantId: '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e99', to: 'active', actor: sre, reason: 'x', correlationId: CORR })).rejects.toMatchObject({ code: 'tenancy.tenant_not_found' });
  });
});
