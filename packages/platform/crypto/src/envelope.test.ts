import { randomBytes } from 'node:crypto';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decrypt, encrypt, isEnvelope, parseEnvelope } from './envelope.ts';
import { hmacOf, hmacKeys } from './hmac.ts';
import { createKeyring, rotate, unwrapDek, wrapDek } from './keys.ts';
import { normalizeCpf, normalizeEmail, normalizePhone } from './normalize.ts';

// T007 — cifra por campo e HMAC de busca (spec 003, research R9; REQ-IDN-004).
const kek = randomBytes(32);

describe('envelope AES-256-GCM', () => {
  it('ida e volta, no formato {key_version, nonce, ciphertext}', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (text) => {
        const ring = createKeyring(kek);
        const sealed = encrypt(ring, text);
        expect(isEnvelope(sealed)).toBe(true);
        const env = parseEnvelope(sealed);
        expect(env.key_version).toBe(1);
        expect(env.nonce).toHaveLength(12);
        expect(decrypt(ring, sealed)).toBe(text);
      }),
    );
  });

  it('nonce único: o mesmo texto cifra diferente a cada vez', () => {
    const ring = createKeyring(kek);
    const a = new Set(Array.from({ length: 200 }, () => parseEnvelope(encrypt(ring, 'Ana Lima')).nonce.toString('hex')));
    expect(a.size).toBe(200);
  });

  it('texto adulterado ou contexto (AAD) trocado é recusado', () => {
    const ring = createKeyring(kek);
    const sealed = encrypt(ring, '+5511900000001', 'identity_consumer.phone');
    expect(decrypt(ring, sealed, 'identity_consumer.phone')).toBe('+5511900000001');
    expect(() => decrypt(ring, sealed, 'identity_consumer.name')).toThrow();
    const [v, n, c] = sealed.split('.') as [string, string, string];
    const flipped = Buffer.from(c, 'base64url');
    flipped[0] = (flipped[0] as number) ^ 1;
    expect(() => decrypt(ring, `${v}.${n}.${flipped.toString('base64url')}`)).toThrow();
  });

  it('rotação: escreve com a DEK nova e lê as versões antigas', () => {
    const v1 = createKeyring(kek);
    const old = encrypt(v1, 'dado antigo');
    const v2 = rotate(v1, kek);
    expect(v2.current).toBe(2);
    expect(parseEnvelope(encrypt(v2, 'novo')).key_version).toBe(2);
    expect(decrypt(v2, old)).toBe('dado antigo');
  });

  it('DEK guardada só cifrada pela KEK; outra KEK não abre', () => {
    const dek = randomBytes(32);
    const wrapped = wrapDek(kek, dek);
    expect(wrapped.includes(dek.toString('base64'))).toBe(false);
    expect(unwrapDek(kek, wrapped).equals(dek)).toBe(true);
    expect(() => unwrapDek(randomBytes(32), wrapped)).toThrow();
  });
});

describe('HMAC de busca', () => {
  const keys = hmacKeys({ phone: randomBytes(32), email: randomBytes(32), cpf: randomBytes(32), otp: randomBytes(32) });

  it('determinístico sobre o valor normalizado, e diferente por tipo de campo', () => {
    expect(hmacOf(keys, 'phone', normalizePhone('(11) 90000-0001') as string)).toEqual(hmacOf(keys, 'phone', normalizePhone('+55 11 90000-0001') as string));
    expect(hmacOf(keys, 'email', normalizeEmail(' Ana@Exemplo.COM ') as string)).toEqual(hmacOf(keys, 'email', 'ana@exemplo.com'));
    expect(hmacOf(keys, 'cpf', normalizeCpf('529.982.247-25') as string)).toEqual(hmacOf(keys, 'cpf', '52998224725'));
    expect(hmacOf(keys, 'phone', '123')).not.toEqual(hmacOf(keys, 'email', '123'));
    expect(hmacOf(keys, 'phone', '+5511900000001')).toHaveLength(32);
  });

  it('normalizadores: celular brasileiro em E.164, e-mail e CPF', () => {
    expect(normalizePhone('11 90000-0001')).toBe('+5511900000001');
    expect(normalizePhone('+1 202 555 0100')).toBeUndefined(); // só Brasil na v1.0
    expect(normalizePhone('abc')).toBeUndefined();
    expect(normalizeEmail('Ana.Lima+x@Exemplo.com')).toBe('ana.lima+x@exemplo.com');
    expect(normalizeEmail('sem-arroba')).toBeUndefined();
    expect(normalizeCpf('529.982.247-25')).toBe('52998224725');
    expect(normalizeCpf('111.111.111-11')).toBeUndefined();
    expect(normalizeCpf('529.982.247-26')).toBeUndefined();
  });
});

describe('reescrita em lote na rotação', () => {
  it('reescreve só os valores de versões antigas, até acabar', async () => {
    const { reencryptAll } = await import('./rotation.ts');
    const v1 = createKeyring(kek);
    const rows = Array.from({ length: 7 }, (_, i) => ({ id: i, name: encrypt(v1, `pessoa ${i}`, 'person.name') }));
    const v2 = rotate(v1, kek);
    rows.push({ id: 99, name: encrypt(v2, 'nova', 'person.name') });
    const n = await reencryptAll(
      v2,
      {
        stale: async (limit, version) => rows.filter((r) => parseEnvelope(r.name).key_version < version).slice(0, limit),
        sealed: (r) => ({ name: { value: r.name, aad: 'person.name' } }),
        save: async (r, u) => void Object.assign(r, u),
      },
      3,
    );
    expect(n).toBe(7);
    expect(rows.every((r) => parseEnvelope(r.name).key_version === 2)).toBe(true);
    expect(rows.map((r) => decrypt(v2, r.name, 'person.name'))).toEqual([...Array.from({ length: 7 }, (_, i) => `pessoa ${i}`), 'nova']);
  });
});
