import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, type Envelope } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startRegistry, type RegistryEnv } from '../__tests__/registry-env.ts';
import { provisioningConsumer, provisioningTopology } from './job.ts';
import { requestProvisioning } from './provision.ts';

// T033 — o job do `workers` consome provisioning_requested e termina em provisioned ou
// provisioning_failed pelo outbox (tenancy-events.asyncapi.yaml).
let env: RegistryEnv;
beforeAll(async () => {
  env = await startRegistry();
});
afterAll(async () => env?.stop());

const requested = async (tenant: string, injectFailures?: number) => {
  await requestProvisioning(env.db, { tenantId: tenant, idempotencyKey: newId(), synthetic: true, actor: { type: 'sre', id: 'sre-test' }, correlationId: newId(), ...(injectFailures ? { injectFailures } : {}) });
  const row = await env.db.selectFrom('tenancy_outbox').select('payload').where('event_type', '=', 'tenancy.tenant.provisioning_requested.v1').where('payload', 'like', `%${tenant}%`).executeTakeFirstOrThrow();
  return parsed(row.payload);
};
// A coluna é JSON: o mysql2 já devolve o objeto.
const parsed = (p: unknown) => (typeof p === 'string' ? JSON.parse(p) : p) as Envelope;
const events = async (tenant: string) =>
  (await env.db.selectFrom('tenancy_outbox').select('event_type').where('payload', 'like', `%${tenant}%`).orderBy('created_at').execute()).map((e) => e.event_type);

describe('job de provisionamento', () => {
  it('assina só provisioning_requested no exchange do tenancy, com DLQ', () => {
    expect(provisioningTopology).toEqual({ exchange: 'tenancy.events', queue: 'tenancy.provisioning', bindings: ['tenancy.tenant.provisioning_requested.v1'], dlq: 'tenancy.provisioning.dlq' });
  });

  it('provisiona e publica provisioned com as versões por domínio', async () => {
    const tenant = newId();
    const job = provisioningConsumer({ migrator: env.admin, baselines: env.baselines, allowFaultInjection: false });
    const msg = await requested(tenant);
    expect(await job.handle(env.db, msg)).toBe('succeeded');
    expect(await events(tenant)).toEqual(['tenancy.tenant.provisioning_requested.v1', 'tenancy.tenant.provisioned.v1']);
    const provisioned = await env.db.selectFrom('tenancy_outbox').select('payload').where('event_type', '=', 'tenancy.tenant.provisioned.v1').where('payload', 'like', `%${tenant}%`).executeTakeFirstOrThrow();
    expect(parsed(provisioned.payload)).toMatchObject({ tenant_id: tenant, data: { from_state: 'provisioning', state: 'active', domain_versions: { catalog: 2 } } });
    // reentrega da mesma mensagem (at-least-once) não refaz nada
    expect(await job.handle(env.db, msg)).toBe('done');
  });

  it('--inject-failure 3 em local/test → provisioning_failed e evento', async () => {
    const tenant = newId();
    const job = provisioningConsumer({ migrator: env.admin, baselines: env.baselines, allowFaultInjection: true, backoffMs: 1 });
    expect(await job.handle(env.db, await requested(tenant, 3))).toBe('failed');
    expect(await events(tenant)).toEqual(['tenancy.tenant.provisioning_requested.v1', 'tenancy.tenant.provisioning_failed.v1']);
    const t = await env.db.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', uuidToBin(tenant)).executeTakeFirstOrThrow();
    expect(t.state).toBe('provisioning_failed');
  });

  it('fora de local/test, a injeção é ignorada', async () => {
    const tenant = newId();
    const job = provisioningConsumer({ migrator: env.admin, baselines: env.baselines, allowFaultInjection: false });
    expect(await job.handle(env.db, await requested(tenant, 3))).toBe('succeeded');
  });
});
