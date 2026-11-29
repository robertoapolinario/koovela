import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { verifyOtpAndSignIn } from '../consumer/stage1.ts';
import { issueChallenge } from '../otp/challenge.ts';

// T093 — app_first_seen sai no primeiro login pelo app, e só nele.
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

async function signIn(phone: string, surface: 'consumer_app' | 'consumer_web') {
  const c = await issueChallenge({ db: env.db, crypto: env.crypto }, { phone, purpose: 'login', ipTrunc: '203.0.113.0', pendingName: 'Ana' });
  return verifyOtpAndSignIn({ db: env.db, crypto: env.crypto, key: env.key }, { challengeId: c.challengeId, code: c.code, surface });
}
const events = async (consumerId: string) =>
  (await env.db.selectFrom('identity_outbox').select('payload').where('event_type', '=', 'identity.consumer.app_first_seen.v1').execute())
    .map((r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { data: Record<string, unknown> })
    .filter((e) => e.data.consumer_id === consumerId);

describe('app_first_seen', () => {
  it('web não publica; o primeiro login pelo app publica sem PII; o segundo não publica de novo', async () => {
    const web = await signIn('+5511981110001', 'consumer_web');
    expect(await events(web.consumer_id)).toHaveLength(0);
    await signIn('+5511981110001', 'consumer_app');
    const first = await events(web.consumer_id);
    expect(first).toHaveLength(1);
    expect(Object.keys(first[0]!.data).sort()).toEqual(['consumer_id', 'first_booking_channel', 'first_seen_on']);
    expect(first[0]!.data.first_booking_channel).toBe('none');
    await signIn('+5511981110001', 'consumer_app');
    expect(await events(web.consumer_id)).toHaveLength(1);
  });
});
