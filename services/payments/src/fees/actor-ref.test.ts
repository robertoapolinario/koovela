import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decodeActorRef, encodeActorRef } from './actor-ref.ts';

describe('actor-ref Crockford Base32 encoding for CHAR(26) (T013)', () => {
  it('faz round-trip sem perdas de UUIDv7 em exatamente 26 caracteres', () => {
    const uuidv7Samples = [
      '01900000-0000-7000-8000-000000000099',
      '0194f3a1-9c2d-7e81-a4b2-5c6d7e8f9012',
      '019b1234-abcd-7fff-b000-fedcba987654',
    ];

    for (const id of uuidv7Samples) {
      const encoded = encodeActorRef(id);
      expect(encoded).toHaveLength(26);
      expect(encoded).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
      expect(decodeActorRef(encoded)).toBe(id);
    }
  });

  it('faz round-trip sem perdas de UUIDv4, extremos de 128 bits e caixa mista', () => {
    const samples = [
      randomUUID(),
      randomUUID(),
      '00000000-0000-0000-0000-000000000000',
      'ffffffff-ffff-ffff-ffff-ffffffffffff',
      'ABCDEF01-2345-4678-9ABC-DEF012345678',
    ];

    for (const id of samples) {
      const encoded = encodeActorRef(id);
      expect(encoded).toHaveLength(26);
      expect(encoded).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
      expect(decodeActorRef(encoded)).toBe(id.toLowerCase());
    }
  });

  it('preserva IDs curtos (<= 26 chars) e string vazia intactos', () => {
    expect(encodeActorRef('')).toBe('');
    expect(decodeActorRef('')).toBe('');

    for (const shortId of ['admin-1', 'admin-2', 'usr_abc123', 'short_id_26_chars_exactly!']) {
      expect(encodeActorRef(shortId)).toBe(shortId);
      expect(decodeActorRef(shortId)).toBe(shortId);
    }
  });

  it('rejeita strings não-UUID maiores que 26 caracteres', () => {
    expect(() => encodeActorRef('not-a-uuid-and-longer-than-26-chars')).toThrow(RangeError);
  });
});
