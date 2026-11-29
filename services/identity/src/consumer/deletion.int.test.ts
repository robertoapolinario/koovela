import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { issueChallenge } from '../otp/challenge.ts';
import { issueSession } from '../sessions/issue.ts';
import { deleteAccount } from './deletion.ts';
import { verifyOtpAndSignIn } from './stage1.ts';

// T078 — exclusão confirmada por OTP: desativada, sessões revogadas, erasure_request; aviso de agendamentos futuros.
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

async function consumer(phone: string): Promise<string> {
  const c = await issueChallenge({ db: env.db, crypto: env.crypto }, { phone, purpose: 'login', ipTrunc: '203.0.113.0', pendingName: 'Ana' });
  return (await verifyOtpAndSignIn({ db: env.db, crypto: env.crypto, key: env.key }, { challengeId: c.challengeId, code: c.code, surface: 'consumer_app' })).consumer_id;
}
const deps = (future = 0) => ({ db: env.db, crypto: env.crypto, revoked: env.revoked, appointments: { count: async () => future } });

describe('exclusão da conta', () => {
  it('OTP de exclusão → desativada, sessões revogadas, erasure_request e o número livre para uma conta nova', async () => {
    const phone = '+5511961112222';
    const id = await consumer(phone);
    const s = await issueSession(env.db, env.key, { subjectKind: 'consumer', subjectId: id, surface: 'consumer_web' });
    const c = await issueChallenge({ db: env.db, crypto: env.crypto }, { phone, purpose: 'account_deletion', ipTrunc: '203.0.113.0' });
    await deleteAccount(deps(), { consumerId: id, challengeId: c.challengeId, code: c.code, channel: 'app' });
    const row = await env.db.selectFrom('identity_consumer').select(['state', 'phone_hmac']).where('consumer_id', '=', uuidToBin(id)).executeTakeFirstOrThrow();
    expect(row.state).toBe('deactivated');
    expect(row.phone_hmac.equals(env.crypto.hash('phone', phone))).toBe(false);
    expect(env.revoked.keys.has(`sess:revoked:${s.session_id}`)).toBe(true);
    const req = await env.db.selectFrom('identity_erasure_request').select(['state', 'channel']).where('consumer_id', '=', uuidToBin(id)).executeTakeFirstOrThrow();
    expect(req).toEqual({ state: 'registered', channel: 'app' });
    // O celular não entra mais na conta antiga: vira uma conta nova.
    expect(await consumer(phone)).not.toBe(id);
  });

  it('código de outra finalidade ou de outro celular não exclui', async () => {
    const id = await consumer('+5511961113333');
    const login = await issueChallenge({ db: env.db, crypto: env.crypto }, { phone: '+5511961113333', purpose: 'login', ipTrunc: '203.0.113.0' });
    await expect(deleteAccount(deps(), { consumerId: id, challengeId: login.challengeId, code: login.code, channel: 'app' })).rejects.toMatchObject({ code: 'identity.otp_invalid' });
    const other = await issueChallenge({ db: env.db, crypto: env.crypto }, { phone: '+5511961114444', purpose: 'account_deletion', ipTrunc: '203.0.113.0' });
    await expect(deleteAccount(deps(), { consumerId: id, challengeId: other.challengeId, code: other.code, channel: 'app' })).rejects.toMatchObject({ code: 'identity.otp_invalid' });
  });

  it('com agendamentos futuros (stub da 009) pede confirmação explícita', async () => {
    const id = await consumer('+5511961115555');
    const c = await issueChallenge({ db: env.db, crypto: env.crypto }, { phone: '+5511961115555', purpose: 'account_deletion', ipTrunc: '203.0.113.0' });
    await expect(deleteAccount(deps(2), { consumerId: id, challengeId: c.challengeId, code: c.code, channel: 'web' })).rejects.toMatchObject({ code: 'identity.future_appointments', vars: { count: 2 } });
    await expect(deleteAccount(deps(2), { consumerId: id, challengeId: c.challengeId, code: c.code, channel: 'web', acknowledgeFutureAppointments: true })).resolves.toMatchObject({ request_id: expect.any(String) });
    void newId;
  });
});
