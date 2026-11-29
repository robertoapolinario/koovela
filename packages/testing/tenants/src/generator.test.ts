import { describe, expect, it } from 'vitest';
import { generateTenants, seedTenants } from './generator.ts';

// T011 — REQ-TEN-060; data-model.md `tenant.synthetic`.
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('gerador de tenants sintéticos', () => {
  it('semente fixa gera os mesmos tenant_id', () => {
    expect(generateTenants(3).map((t) => t.tenant_id)).toEqual(generateTenants(3).map((t) => t.tenant_id));
    expect(generateTenants(3, 7).map((t) => t.tenant_id)).not.toEqual(generateTenants(3, 8).map((t) => t.tenant_id));
  });

  it('todos são sintéticos, UUIDv7 distintos e com o schema derivado do id', () => {
    const ts = generateTenants(50);
    expect(ts.every((t) => t.synthetic === true)).toBe(true);
    expect(ts.every((t) => UUID_V7.test(t.tenant_id))).toBe(true);
    expect(new Set(ts.map((t) => t.tenant_id)).size).toBe(50);
    expect(ts[0]?.schema_name).toBe(`t_${ts[0]?.tenant_id.replace(/-/g, '')}`);
  });

  it('a lista menor é prefixo da maior (3 locais e no CI, 50 em staging)', () => {
    expect(generateTenants(50).slice(0, 3)).toEqual(generateTenants(3));
  });

  it('seedTenants provisiona cada tenant pelo executor recebido, em ordem', async () => {
    const seen: string[] = [];
    const out = await seedTenants(3, async (t) => void seen.push(t.tenant_id));
    expect(seen).toEqual(out.map((t) => t.tenant_id));
  });
});
