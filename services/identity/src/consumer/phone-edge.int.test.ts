import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { issueChallenge } from '../otp/challenge.ts';
import { confirmPhoneChange, startPhoneChange } from './phone-change.ts';
import { verifyOtpAndSignIn } from './stage1.ts';
import { confirmEmail, updateProfile } from './stage2.ts';

// T079 — troca de número, aparelho novo em conta antiga e celular reciclado (REQ-IDN-072, SC-009).
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

const NOW = new Date('2026-11-28T12:00:00Z');
async function signIn(phone: string, opts: { birthDate?: string; now?: Date } = {}) {
  const c = await issueChallenge({ db: env.db, crypto: env.crypto }, { phone, purpose: 'login', ipTrunc: '203.0.113.0', pendingName: 'Ana', now: opts.now ?? NOW });
  return { c, run: (birthDate?: string) => verifyOtpAndSignIn({ db: env.db, crypto: env.crypto, key: env.key }, { challengeId: c.challengeId, code: c.code, surface: 'consumer_app', now: opts.now ?? NOW, ...(birthDate ? { birthDate } : {}) }) };
}
/** Conta com etapa 2 completa (CPF, nascimento e e-mail confirmado). */
async function stage2(phone: string, cpf: string): Promise<string> {
  const id = (await (await signIn(phone)).run()).consumer_id;
  await updateProfile({ db: env.db, crypto: env.crypto }, id, { cpf, birth_date: '1990-05-01', email: `${cpf}@exemplo.com.br` }, { now: NOW });
  // Confirma o e-mail direto pelo token gravado (o envio está coberto em stage2.int.test.ts).
  const { randomBytes, createHash } = await import('node:crypto');
  const token = randomBytes(32).toString('base64url');
  await env.db.updateTable('identity_email_verification').set({ token_hash: createHash('sha256').update(token).digest() }).where('subject_id', '=', uuidToBin(id)).where('used_at', 'is', null).execute();
  await confirmEmail({ db: env.db, crypto: env.crypto }, token, NOW);
  return id;
}

describe('troca de número', () => {
  it('com OTP no número novo e no antigo', async () => {
    const id = (await (await signIn('+5511971110001')).run()).consumer_id;
    const s = await startPhoneChange({ db: env.db, crypto: env.crypto, now: () => NOW }, { consumerId: id, newPhone: '+5511971110002', ipTrunc: '203.0.113.0' });
    const codes = await env.db.selectFrom('identity_outbox').select('payload').where('event_type', '=', 'identity.otp.send_requested.v1').execute();
    const codeOf = (challengeId: string) => {
      const p = codes.map((r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { data: { challenge_id: string; code_ciphertext: string } }).find((x) => x.data.challenge_id === challengeId);
      return env.crypto.open('identity.otp.code', p?.data.code_ciphertext as string);
    };
    await expect(confirmPhoneChange({ db: env.db, crypto: env.crypto, now: () => NOW }, { consumerId: id, newChallengeId: s.new_challenge_id, newCode: codeOf(s.new_challenge_id) })).rejects.toMatchObject({ code: 'identity.phone_change_unverified' });
    // O desafio novo foi consumido na tentativa sem prova: começa de novo.
    const s2 = await startPhoneChange({ db: env.db, crypto: env.crypto, now: () => NOW }, { consumerId: id, newPhone: '+5511971110002', ipTrunc: '203.0.113.0' });
    const fresh = await env.db.selectFrom('identity_outbox').select('payload').where('event_type', '=', 'identity.otp.send_requested.v1').execute();
    codes.splice(0, codes.length, ...fresh);
    await confirmPhoneChange({ db: env.db, crypto: env.crypto, now: () => NOW }, { consumerId: id, newChallengeId: s2.new_challenge_id, newCode: codeOf(s2.new_challenge_id), oldChallengeId: s2.old_challenge_id, oldCode: codeOf(s2.old_challenge_id) });
    const row = await env.db.selectFrom('identity_consumer').select('phone_hmac').where('consumer_id', '=', uuidToBin(id)).executeTakeFirstOrThrow();
    expect(row.phone_hmac.equals(env.crypto.hash('phone', '+5511971110002'))).toBe(true);
    const ev = await env.db.selectFrom('identity_outbox').select('event_type').where('event_type', '=', 'identity.consumer.phone_changed.v1').execute();
    expect(ev).toHaveLength(1);
  });

  it('sem o número antigo: e-mail confirmado + data de nascimento; data errada recusa', async () => {
    const id = await stage2('+5511971120001', '11144477735');
    const deps = { db: env.db, crypto: env.crypto, now: () => NOW };
    const codeFor = async (challengeId: string) => {
      const rows = await env.db.selectFrom('identity_outbox').select('payload').where('event_type', '=', 'identity.otp.send_requested.v1').execute();
      const p = rows.map((r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { data: { challenge_id: string; code_ciphertext: string } }).find((x) => x.data.challenge_id === challengeId);
      return env.crypto.open('identity.otp.code', p?.data.code_ciphertext as string);
    };
    const a = await startPhoneChange(deps, { consumerId: id, newPhone: '+5511971120002', ipTrunc: '203.0.113.0' });
    await expect(confirmPhoneChange(deps, { consumerId: id, newChallengeId: a.new_challenge_id, newCode: await codeFor(a.new_challenge_id), birthDate: '1991-05-01' })).rejects.toMatchObject({ code: 'identity.phone_change_unverified' });
    const b = await startPhoneChange(deps, { consumerId: id, newPhone: '+5511971120002', ipTrunc: '203.0.113.0' });
    await expect(confirmPhoneChange(deps, { consumerId: id, newChallengeId: b.new_challenge_id, newCode: await codeFor(b.new_challenge_id), birthDate: '1990-05-01' })).resolves.toBeUndefined();
  });
});

describe('celular reciclado (aparelho novo em conta antiga)', () => {
  it('etapa 2 e mais de 180 dias sem acesso: pede a data de nascimento; errada não abre a conta', async () => {
    const phone = '+5511971130001';
    const id = await stage2(phone, '52998224725');
    await env.db.updateTable('identity_consumer').set({ last_seen_at: new Date(NOW.getTime() - 181 * 24 * 3_600_000) }).where('consumer_id', '=', uuidToBin(id)).execute();
    const sessionsOf = async () => (await env.db.selectFrom('identity_session').select('session_id').where('subject_id', '=', uuidToBin(id)).execute()).length;
    const before = await sessionsOf();
    const first = await signIn(phone);
    await expect(first.run()).rejects.toMatchObject({ code: 'identity.birth_date_required', status: 409 });
    // O mesmo desafio vale para a segunda tentativa, agora com a data.
    await expect(first.run('2000-01-01')).rejects.toMatchObject({ code: 'identity.birth_date_mismatch' });
    // Depois da data errada, o desafio morre: o novo dono do número não abre a conta antiga.
    await expect(first.run('1990-05-01')).rejects.toMatchObject({ code: 'identity.otp_invalid' });
    expect(await sessionsOf()).toBe(before);
    const ok = await signIn(phone);
    await expect(ok.run('1990-05-01')).resolves.toMatchObject({ consumer_id: id });
  });

  it('conta usada recentemente não pede a data', async () => {
    const id = await stage2('+5511971140001', '39053344705');
    await expect((await signIn('+5511971140001')).run()).resolves.toMatchObject({ consumer_id: id });
  });
});
