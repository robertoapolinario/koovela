import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { createStaff } from '../__tests__/staff-fixtures.ts';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { onboardingReadyConsumer } from './onboarding-ready.ts';

// Spec 005 (T024): onboarding que seguiu em segundo plano → o identity avisa a pessoa por e-mail.
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
}, 180_000);
afterAll(async () => env?.stop());

const ev = (data: Record<string, unknown>) => createEnvelope({ event_type: 'tenancy.client.onboarded.v1', data, correlation_id: newId(), actor: { type: 'system', id: 'tenancy' }, tenant_id: newId() });

describe('aviso de conta pronta', () => {
  it('só com notify_owner_by_email: pede o e-mail na fila, sem o endereço em claro', async () => {
    const s = await createStaff(env);
    const c = onboardingReadyConsumer({ crypto: async () => env.crypto });
    expect(await c.handle(env.db, ev({ owner_account_id: s.account, notify_owner_by_email: false }))).toBe('ignored');
    expect(await c.handle(env.db, ev({ owner_account_id: s.account, notify_owner_by_email: true }))).toBe('sent');
    const rows = await env.db.selectFrom('identity_outbox').select('payload').where('event_type', '=', 'identity.email.notice_requested.v1').execute();
    const last = rows.at(-1)?.payload;
    const text = typeof last === 'string' ? last : JSON.stringify(last);
    expect(text).toContain('onboarding_ready');
    expect(text).not.toContain(s.email);
  });
});
