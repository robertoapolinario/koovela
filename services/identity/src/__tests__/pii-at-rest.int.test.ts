import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isEnvelope } from '@koovela/platform-crypto';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { PII_COLUMNS } from '../db.ts';
import { startIdentity, type IdentityEnv } from './identity-env.ts';

/**
 * T008 — "campo @pii em claro" (CONST IV; data-model.md, colunas 🔒): nenhuma coluna 🔒 aceita valor
 * em claro pela conexão do domínio, e todo valor gravado nelas é envelope cifrado.
 */
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

const SEALED_COLUMNS = [
  'identity_consumer.name',
  'identity_consumer.phone',
  'identity_consumer.email',
  'identity_consumer.cpf',
  'identity_consumer.birth_date',
  'identity_person.display_name',
  'identity_staff_account.email',
  'identity_staff_account.mfa_totp_secret',
  'identity_mfa_challenge.pending_totp_secret',
  'identity_invitation.email',
  'identity_otp_challenge.phone',
  'identity_otp_challenge.pending_name',
  // Correção de 2026-11-29 (data-model.md `staff_signup`): pedido de cadastro antes da confirmação.
  'identity_staff_signup.email',
  'identity_staff_signup.display_name',
];

describe('dado pessoal em repouso', () => {
  it('a lista do guarda é exatamente a das colunas 🔒 do data-model', () => {
    expect(Object.entries(PII_COLUMNS).flatMap(([t, cs]) => cs.map((c) => `${t}.${c}`)).sort()).toEqual([...SEALED_COLUMNS].sort());
  });

  it('INSERT com valor em claro numa coluna 🔒 é recusado antes de ir ao banco', async () => {
    const c = env.crypto;
    const phone = '+5511900000001';
    const base = { consumer_id: uuidToBin(newId()), name: c.seal('identity_consumer.name', 'Ana'), phone: c.seal('identity_consumer.phone', phone), phone_hmac: c.hash('phone', phone), state: 'active' as const };
    await expect(env.db.insertInto('identity_consumer').values({ ...base, name: 'Ana Lima' }).execute()).rejects.toMatchObject({ code: 'pii_plaintext' });
    await expect(env.db.insertInto('identity_consumer').values({ ...base, phone: phone }).execute()).rejects.toMatchObject({ code: 'pii_plaintext' });
    await expect(env.db.insertInto('identity_person').values({ person_id: uuidToBin(newId()), display_name: 'Ana' }).execute()).rejects.toMatchObject({ code: 'pii_plaintext' });
    expect(Number((await env.db.selectFrom('identity_consumer').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow()).n)).toBe(0);
    await env.db.insertInto('identity_consumer').values(base).execute();
  });

  it('UPDATE com valor em claro numa coluna 🔒 é recusado', async () => {
    await expect(env.db.updateTable('identity_consumer').set({ email: 'ana@exemplo.com' }).execute()).rejects.toMatchObject({ code: 'pii_plaintext' });
    await expect(env.db.updateTable('identity_consumer').set({ cpf: '52998224725' }).execute()).rejects.toMatchObject({ code: 'pii_plaintext' });
    await env.db.updateTable('identity_consumer').set({ email: env.crypto.seal('identity_consumer.email', 'ana@exemplo.com') }).execute();
  });

  it('varredura: todo valor não nulo das colunas 🔒 no banco é envelope cifrado', async () => {
    for (const col of SEALED_COLUMNS) {
      const [table, column] = col.split('.') as [string, string];
      const rows = await sql<{ v: string | null }>`SELECT ${sql.id(column)} AS v FROM ${sql.id('koovela_identity', table)} WHERE ${sql.id(column)} IS NOT NULL`.execute(env.root);
      for (const r of rows.rows) expect(isEnvelope(r.v), `${col} em claro`).toBe(true);
    }
  });
});
