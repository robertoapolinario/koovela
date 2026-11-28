import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fakeEmail } from '@koovela/platform-email';
import type { Envelope } from '@koovela/platform-outbox';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { emailSendConsumer } from './email-worker.ts';
import { confirmEmail, getProfile, updateProfile } from './stage2.ts';

/**
 * T034 — etapa 2 (REQ-IDN-003/005/006): CPF inválido recusado; CPF de outra conta recusado sem
 * revelá-la; menor de 18 recusado; e-mail só vale com o link confirmado; cifrado no banco.
 */
let env: IdentityEnv;
const mail = fakeEmail();
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

const NOW = new Date('2026-11-28T12:00:00Z');
const deps = () => ({ db: env.db, crypto: env.crypto });

async function newConsumer(phone: string): Promise<string> {
  const id = newId();
  await env.db
    .insertInto('identity_consumer')
    .values({ consumer_id: uuidToBin(id), name: env.crypto.seal('identity_consumer.name', 'Ana'), phone: env.crypto.seal('identity_consumer.phone', phone), phone_hmac: env.crypto.hash('phone', phone), state: 'active', last_seen_at: NOW })
    .execute();
  return id;
}

/** Faz o papel da fila: entrega o pedido de e-mail ao worker e devolve o token do link. */
async function linkFor(to: string): Promise<string> {
  const rows = await env.db.selectFrom('identity_outbox').select('payload').where('event_type', '=', 'identity.email.verification_requested.v1').execute();
  const worker = emailSendConsumer({ crypto: async () => env.crypto, email: () => mail, links: () => ({ consumer: 'https://app.koovela.test', staff: 'https://painel.koovela.test' }) });
  for (const r of rows) await worker.handle(env.db, (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as Envelope);
  const text = mail.last(to)?.text ?? '';
  return decodeURIComponent(/token=([^\s]+)/.exec(text)?.[1] ?? '');
}

describe('etapa 2 do consumidor', () => {
  it('CPF com dígito inválido é recusado', async () => {
    const id = await newConsumer('+5511951110001');
    await expect(updateProfile(deps(), id, { cpf: '12345678900' }, { now: NOW })).rejects.toMatchObject({ code: 'identity.cpf_invalid', status: 422 });
  });

  it('CPF de outra conta é recusado com o mesmo erro do CPF inválido, sem revelar a conta', async () => {
    const a = await newConsumer('+5511951110002');
    const b = await newConsumer('+5511951110003');
    await updateProfile(deps(), a, { cpf: '529.982.247-25'.replace(/\D/g, '') }, { now: NOW });
    const err = await updateProfile(deps(), b, { cpf: '52998224725' }, { now: NOW }).catch((e: unknown) => e as { code: string; status: number; vars: unknown });
    expect(err).toMatchObject({ code: 'identity.cpf_invalid', status: 422, vars: {} });
    expect(JSON.stringify(err)).not.toContain(a);
  });

  it('menor de 18 anos é recusado; 18 completos no dia é aceito', async () => {
    const id = await newConsumer('+5511951110004');
    await expect(updateProfile(deps(), id, { birth_date: '2008-11-29' }, { now: NOW })).rejects.toMatchObject({ code: 'identity.underage' });
    await expect(updateProfile(deps(), id, { birth_date: '2008-11-28' }, { now: NOW })).resolves.toMatchObject({ birth_date: '2008-11-28' });
  });

  it('e-mail só vale com o link; etapa 2 completa; dados mascarados e cifrados', async () => {
    const id = await newConsumer('+5511951110005');
    let p = await updateProfile(deps(), id, { cpf: '11144477735', birth_date: '1990-05-01', email: 'Ana.Souza@Exemplo.com.br' }, { now: NOW });
    expect(p).toMatchObject({ email: 'ana.souza@exemplo.com.br', email_verified: false, profile_stage: 1, cpf_masked: '***.444.777-**', phone_masked: '+55 11 9****-0005' });
    const token = await linkFor('ana.souza@exemplo.com.br');
    expect(token.length).toBeGreaterThan(30);
    expect(await confirmEmail(deps(), token, NOW)).toEqual({ kind: 'consumer', profile_stage: 2 });
    await expect(confirmEmail(deps(), token, NOW)).rejects.toMatchObject({ code: 'identity.email_link_invalid' }); // uso único
    p = await getProfile(deps(), id);
    expect(p).toMatchObject({ email_verified: true, profile_stage: 2 });
    const row = await env.db.selectFrom('identity_consumer').selectAll().where('consumer_id', '=', uuidToBin(id)).executeTakeFirstOrThrow();
    expect(JSON.stringify(row)).not.toMatch(/11144477735|1990-05-01|exemplo\.com/);
    const done = await env.db.selectFrom('identity_outbox').select('event_type').where('event_type', '=', 'identity.consumer.profile_completed.v1').execute();
    expect(done).toHaveLength(1);
  });

  it('link vencido (24 h) ou de e-mail já trocado não confirma', async () => {
    const id = await newConsumer('+5511951110006');
    await updateProfile(deps(), id, { email: 'primeiro@exemplo.com.br' }, { now: NOW });
    const first = await linkFor('primeiro@exemplo.com.br');
    await updateProfile(deps(), id, { email: 'segundo@exemplo.com.br' }, { now: NOW });
    await expect(confirmEmail(deps(), first, NOW)).rejects.toMatchObject({ code: 'identity.email_link_invalid' });
    const second = await linkFor('segundo@exemplo.com.br');
    await expect(confirmEmail(deps(), second, new Date(NOW.getTime() + 24 * 3_600_000 + 1))).rejects.toMatchObject({ code: 'identity.email_link_invalid' });
  });

  it('CPF e nascimento gravados não mudam pelo app (só o suporte)', async () => {
    const id = await newConsumer('+5511951110007');
    await updateProfile(deps(), id, { cpf: '39053344705', birth_date: '1985-01-01' }, { now: NOW });
    await expect(updateProfile(deps(), id, { cpf: '52998224725' }, { now: NOW })).rejects.toMatchObject({ code: 'identity.cpf_locked' });
    await expect(updateProfile(deps(), id, { birth_date: '1986-01-01' }, { now: NOW })).rejects.toMatchObject({ code: 'identity.birth_date_locked' });
    await expect(updateProfile(deps(), id, { cpf: '39053344705', birth_date: '1985-01-01' }, { now: NOW })).resolves.toBeTruthy();
  });
});
