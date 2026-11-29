import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startRegistry, type RegistryEnv } from '../__tests__/registry-env.ts';
import { transitionTenant } from './commands.ts';
import { createTenant, transition } from './state-machine.ts';
import { fraudActionConsumer, suspend } from './suspension.ts';

// T089 — motivos de suspensão como conjunto (data-model.md `tenant_suspension`; análise da 021).
let env: RegistryEnv;
const billing = { type: 'service' as const, id: 'billing' };

beforeAll(async () => {
  env = await startRegistry();
});
afterAll(async () => env?.stop());

async function activeTenant(): Promise<string> {
  const id = newId();
  await createTenant(env.db, { tenantId: id, actor: { type: 'sre', id: 't' }, reason: 'teste', correlationId: newId(), synthetic: true });
  await transition(env.db, { tenantId: id, to: 'active', actor: { type: 'system', id: 't' }, reason: 'teste', correlationId: newId() });
  return id;
}
const stateOf = (id: string) => env.db.selectFrom('tenancy_tenant').select(['state', 'state_reason']).where('tenant_id', '=', uuidToBin(id)).executeTakeFirstOrThrow();
const open = async (id: string) =>
  (await env.db.selectFrom('tenancy_tenant_suspension').select(['reason', 'source']).where('tenant_id', '=', uuidToBin(id)).where('ended_at', 'is', null).orderBy('reason').execute()).map((r) => `${r.reason}/${r.source}`);
const fraud = (tenantId: string, event: 'applied' | 'reverted' | 'expired') =>
  createEnvelope({ event_type: `backoffice.fraud_action.${event}.v1`, data: { action_id: newId(), kind: 'suspend_tenant', target_kind: 'tenant', target_id: tenantId, tenant_id: tenantId }, correlation_id: newId(), actor: { type: 'system', id: 'backoffice' }, tenant_id: tenantId });
const pay = (id: string, to: 'suspended' | 'active') =>
  transitionTenant(env.db, { tenantId: id, to, reason: to === 'suspended' ? 'fatura vencida' : 'pagamento confirmado', reasonCode: 'billing_overdue', idempotencyKey: newId(), actor: billing, correlationId: newId() });

describe('motivos de suspensão', () => {
  it('cobrança e fraude: o pagamento não reativa até a 021 reverter', async () => {
    const id = await activeTenant();
    const consumer = fraudActionConsumer();
    expect((await pay(id, 'suspended')).state).toBe('suspended');
    expect(await consumer.handle(env.db, fraud(id, 'applied'))).toBe('already_suspended');
    expect(await open(id)).toEqual(['billing_overdue/billing', 'fraud/backoffice']);
    expect(await stateOf(id)).toEqual({ state: 'suspended', state_reason: 'fraud' });

    expect((await pay(id, 'active')).state).toBe('suspended');
    expect(await open(id)).toEqual(['fraud/backoffice']);
    expect(await stateOf(id)).toEqual({ state: 'suspended', state_reason: 'fraud' });

    expect(await consumer.handle(env.db, fraud(id, 'reverted'))).toBe('active');
    expect(await open(id)).toEqual([]);
    expect(await stateOf(id)).toEqual({ state: 'active', state_reason: null });
  });

  it('o motivo principal segue a prioridade; repetir o mesmo motivo não abre outro', async () => {
    const id = await activeTenant();
    const s = { tenantId: id, source: 'tenancy', actor: { type: 'sre' as const, id: 'sre' }, note: 'teste', correlationId: newId() };
    expect(await suspend(env.db, { ...s, reason: 'manual' })).toBe('suspended');
    expect(await suspend(env.db, { ...s, reason: 'manual' })).toBe('already_suspended');
    expect(await suspend(env.db, { ...s, reason: 'version_lag' })).toBe('already_suspended');
    expect(await open(id)).toEqual(['manual/tenancy', 'version_lag/tenancy']);
    expect((await stateOf(id)).state_reason).toBe('version_lag');
    // Uma transição só: a primeira suspensão.
    const transitions = await env.db.selectFrom('tenancy_tenant_state_transition').select('to_state').where('tenant_id', '=', uuidToBin(id)).execute();
    expect(transitions.map((t) => t.to_state)).toEqual(['provisioning', 'active', 'suspended']);
  });

  it('ação de antifraude que não é suspend_tenant, ou tenant arquivado, não muda nada', async () => {
    const id = await activeTenant();
    const consumer = fraudActionConsumer();
    const other = createEnvelope({ event_type: 'backoffice.fraud_action.applied.v1', data: { kind: 'hold_points', tenant_id: id }, correlation_id: newId(), actor: { type: 'system', id: 'b' }, tenant_id: id });
    expect(await consumer.handle(env.db, other)).toBe('ignored');
    await pay(id, 'suspended');
    await transitionTenant(env.db, { tenantId: id, to: 'archived', reason: 'encerramento', reasonCode: null, idempotencyKey: newId(), actor: { type: 'sre', id: 'sre' }, correlationId: newId() });
    expect(await consumer.handle(env.db, fraud(id, 'applied'))).toBe('refused:tenancy.transition_not_allowed');
  });
});
