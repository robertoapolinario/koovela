import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startRegistry, type RegistryEnv } from '../__tests__/registry-env.ts';
import { InjectedFailure, provisionWithRetry, requestProvisioning, runProvisioning, type ProvisionStep } from './provision.ts';

// T026 — derrubar a conexão no meio e repetir termina `active`; 3 falhas → `provisioning_failed`
// (data-model.md `provisioning_request.attempts`, `provisioning_request.last_error_code`; REQ-TEN-024).
let env: RegistryEnv;
beforeAll(async () => {
  env = await startRegistry();
});
afterAll(async () => env?.stop());

const actor = { type: 'sre' as const, id: 'sre-test' };
const request = (tenantId: string, key = newId()) => requestProvisioning(env.db, { tenantId, idempotencyKey: key, synthetic: true, actor, correlationId: newId() });
const reqRow = (tenantId: string) =>
  env.db.selectFrom('tenancy_provisioning_request').select(['status', 'attempts', 'last_error_code']).where('tenant_id', '=', uuidToBin(tenantId)).orderBy('request_id', 'desc').executeTakeFirstOrThrow();
const state = async (tenantId: string) => (await env.db.selectFrom('tenancy_tenant').select(['state', 'state_reason']).where('tenant_id', '=', uuidToBin(tenantId)).executeTakeFirstOrThrow());

describe('retomada do provisionamento', () => {
  it.each(['baselines', 'versions', 'grants', 'verify', 'activate'] as ProvisionStep[])('conexão cai em %s → repetir termina active', async (step) => {
    const tenant = newId();
    const key = newId();
    const { request_id } = await request(tenant, key);
    // a conexão do executor cai no meio do passo: o processo morre sem concluir
    const dropped = { db: env.db, migrator: { ...env.admin, port: 1 }, baselines: env.baselines };
    const crash = { db: env.db, migrator: env.admin, baselines: env.baselines, fault: async (s: ProvisionStep) => { if (s === step) throw Object.assign(new Error('conexão perdida'), { code: 'ECONNRESET' }); } };
    expect(await runProvisioning(step === 'baselines' ? dropped : crash, request_id)).toBe('retry');
    expect((await reqRow(tenant)).last_error_code).toMatch(new RegExp(`^${step === 'baselines' ? 'schema' : step}:`));
    // repetir o pedido com a mesma chave reenfileira e um worker termina
    expect((await request(tenant, key)).request_id).toBe(request_id);
    expect(await provisionWithRetry({ db: env.db, migrator: env.admin, baselines: env.baselines, backoffMs: 1 }, request_id)).toBe('succeeded');
    expect(await state(tenant)).toEqual({ state: 'active', state_reason: null });
    expect(await reqRow(tenant)).toEqual({ status: 'succeeded', attempts: 2, last_error_code: null });
  });

  it('3 falhas injetadas → provisioning_failed, com o código sem dado de linha', async () => {
    const tenant = newId();
    const { request_id } = await request(tenant);
    const finished: string[] = [];
    const deps = {
      db: env.db,
      migrator: env.admin,
      baselines: env.baselines,
      backoffMs: 1,
      fault: (s: ProvisionStep) => {
        if (s === 'grants') throw new InjectedFailure('falha injetada');
      },
      onFinished: (o: string) => finished.push(o),
    };
    expect(await provisionWithRetry(deps, request_id)).toBe('failed');
    expect(await reqRow(tenant)).toEqual({ status: 'failed', attempts: 3, last_error_code: 'grants:provisioning_injected_failure' });
    expect(await state(tenant)).toEqual({ state: 'provisioning_failed', state_reason: 'grants:provisioning_injected_failure' });
    expect(finished).toEqual(['failed']);
    const events = await env.db.selectFrom('tenancy_outbox').select('event_type').where('payload', 'like', `%${tenant}%`).orderBy('created_at').execute();
    expect(events.map((e) => e.event_type)).toEqual(['tenancy.tenant.provisioning_requested.v1', 'tenancy.tenant.provisioning_failed.v1']);
  });

  it('depois de provisioning_failed, uma chave nova provisiona de novo até active', async () => {
    const tenant = newId();
    const failing = { db: env.db, migrator: env.admin, baselines: env.baselines, backoffMs: 1, fault: () => { throw new InjectedFailure('x'); } };
    await provisionWithRetry(failing, (await request(tenant)).request_id);
    const again = await request(tenant);
    expect(await provisionWithRetry({ db: env.db, migrator: env.admin, baselines: env.baselines }, again.request_id)).toBe('succeeded');
    expect((await state(tenant)).state).toBe('active');
  });
});
