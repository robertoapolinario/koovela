import { describe, expect, it } from 'vitest';
import { parseSchemaName, schemaNameFor } from './schema-name.ts';

// T006 — data-model.md `tenant.schema_name` (VARCHAR(64), `t_<hex32>`); REQ-TEN-002.
const TENANT = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f';

describe('nome do schema do tenant', () => {
  it('é t_<hex32>, derivado só do tenant_id (UUIDv7)', () => {
    expect(schemaNameFor(TENANT)).toBe('t_0190f0a12b3c7d4e8f506a7b8c9d0e1f');
  });

  it('é determinístico e cabe no limite de 64 caracteres do MySQL', () => {
    const name = schemaNameFor(TENANT);
    expect(schemaNameFor(TENANT)).toBe(name);
    expect(name.length).toBeLessThanOrEqual(64);
    expect(name).toMatch(/^t_[0-9a-f]{32}$/);
  });

  it('normaliza maiúsculas do identificador', () => {
    expect(schemaNameFor(TENANT.toUpperCase())).toBe(schemaNameFor(TENANT));
  });

  it.each([
    ['slug do negócio', 'salao-agata'],
    ['nome com espaço', 'Salão Ágata'],
    ['UUID v4 (não é v7)', '3b241101-e2bb-4255-8caf-4136c566a962'],
    ['vazio', ''],
    ['injeção de SQL', "0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f`; DROP DATABASE x; --"],
  ])('recusa %s', (_caso, value) => {
    expect(() => schemaNameFor(value)).toThrow(/tenant_id/);
  });

  it('faz o caminho inverso e recusa o que não é schema de tenant', () => {
    expect(parseSchemaName(schemaNameFor(TENANT))).toBe(TENANT);
    expect(parseSchemaName('koovela_platform')).toBeUndefined();
    expect(parseSchemaName('r_0190f0a12b3c7d4e8f506a7b8c9d0e1f_20261127')).toBeUndefined();
    expect(parseSchemaName('t_0190f0a12b3c7d4e8f506a7b8c9d0e1')).toBeUndefined();
  });
});
