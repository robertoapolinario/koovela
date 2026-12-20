import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { isPayeeEnvelope, openPayeeField, sealPayeeField } from './crypto.ts';

const ORIGINAL_ENV = {
  KOOVELA_ENV: process.env.KOOVELA_ENV,
  CRYPTO_KEK_REF: process.env.CRYPTO_KEK_REF,
  CRYPTO_KEK_LOCAL: process.env.CRYPTO_KEK_LOCAL,
};

function restoreEnv(): void {
  for (const [k, v] of Object.entries(ORIGINAL_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

afterEach(() => {
  restoreEnv();
});

describe('payees envelope crypto fail-closed (CONST IV/XII, T073)', () => {
  it('falha fechado quando KOOVELA_ENV está indefinida (nunca assume local nem gera chave efêmera)', () => {
    delete process.env.KOOVELA_ENV;
    delete process.env.CRYPTO_KEK_REF;
    delete process.env.CRYPTO_KEK_LOCAL;

    expect(() => sealPayeeField('12345678901', 'payments_payee.holder_document')).toThrow();
  });

  it('falha fechado quando KOOVELA_ENV=production sem KEK configurada', () => {
    process.env.KOOVELA_ENV = 'production';
    delete process.env.CRYPTO_KEK_REF;
    delete process.env.CRYPTO_KEK_LOCAL;

    expect(() => sealPayeeField('12345678901', 'payments_payee.holder_document')).toThrow(/KEK/);
  });

  it('recusa CRYPTO_KEK_LOCAL quando KOOVELA_ENV=production', () => {
    process.env.KOOVELA_ENV = 'production';
    delete process.env.CRYPTO_KEK_REF;
    process.env.CRYPTO_KEK_LOCAL = randomBytes(32).toString('base64');

    expect(() => sealPayeeField('12345678901', 'payments_payee.holder_document')).toThrow(/KEK/);
  });

  it('cifra e decifra com CRYPTO_KEK_LOCAL em KOOVELA_ENV=test e amarra por AAD', () => {
    process.env.KOOVELA_ENV = 'test';
    delete process.env.CRYPTO_KEK_REF;
    process.env.CRYPTO_KEK_LOCAL = randomBytes(32).toString('base64');

    const sealed = sealPayeeField('12345678000199', 'payments_payee.holder_document');
    expect(isPayeeEnvelope(sealed)).toBe(true);
    expect(openPayeeField(sealed, 'payments_payee.holder_document')).toBe('12345678000199');
    expect(() => openPayeeField(sealed, 'payments_payee.bank_account')).toThrow();
  });
});
