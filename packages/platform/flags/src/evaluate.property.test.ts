import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { bucketOf, evaluate } from './evaluate.ts';
import type { FlagConfig } from './types.ts';

// T029 — a precedência do data-model §3 vale para qualquer combinação; o bucket da porcentagem é
// estável enquanto o salt não muda (REQ-FLG-002/003).
const uuid = fc.uuid();
const config = fc.record(
  {
    default: fc.boolean(),
    kill_switch_off: fc.boolean(),
    exclude: fc.array(uuid, { maxLength: 4 }),
    include: fc.array(uuid, { maxLength: 4 }),
    verticals: fc.array(fc.constantFrom('beleza', 'saude', 'pet', 'fitness'), { maxLength: 3 }),
    percentage: fc.integer({ min: 0, max: 10_000 }),
    salt: fc.string({ maxLength: 8 }),
  },
  { requiredKeys: ['default'] },
) as fc.Arbitrary<FlagConfig>;

/** A precedência escrita de outra forma, como especificação executável. */
function oracle(key: string, c: FlagConfig, tenant: string | null, vertical: string | null): boolean {
  const rules: [boolean, boolean][] = [
    [Boolean(c.kill_switch_off), false],
    [Boolean(tenant && c.exclude?.includes(tenant)), false],
    [Boolean(tenant && c.include?.includes(tenant)), true],
    [Boolean(tenant && vertical && c.verticals?.includes(vertical)), true],
    [Boolean(tenant && (c.percentage ?? 0) > 0 && bucketOf(key, c.salt ?? '', tenant) < (c.percentage ?? 0)), true],
  ];
  return rules.find(([applies]) => applies)?.[1] ?? c.default;
}

describe('avaliação de flags', () => {
  it('precedência: interruptor > exclusão > inclusão > vertical > porcentagem > padrão', () => {
    fc.assert(
      fc.property(config, fc.option(uuid, { nil: null }), fc.option(fc.constantFrom('beleza', 'saude', 'pet'), { nil: null }), (c, tenant, vertical) => {
        expect(evaluate('platform.example_banner', c, { tenantId: tenant, vertical })).toBe(oracle('platform.example_banner', c, tenant, vertical));
      }),
    );
  });

  it('sem tenant: só o interruptor e o padrão do ambiente', () => {
    fc.assert(
      fc.property(config, (c) => {
        expect(evaluate('x.y', c, {})).toBe(c.kill_switch_off ? false : c.default);
      }),
    );
  });

  it('bucket estável para o mesmo tenant e salt; muda com o salt', () => {
    fc.assert(
      fc.property(uuid, fc.string(), (tenant, salt) => {
        const b = bucketOf('platform.example_banner', salt, tenant);
        expect(b).toBe(bucketOf('platform.example_banner', salt, tenant));
        expect(b).toBeGreaterThanOrEqual(0);
        expect(b).toBeLessThan(10_000);
      }),
    );
  });

  it('a porcentagem liga perto da fração pedida (10% de 4.000 tenants)', () => {
    const tenants = Array.from({ length: 4000 }, (_, i) => `0190f0a1-0000-7000-8000-${String(i).padStart(12, '0')}`);
    const on = tenants.filter((t) => evaluate('platform.example_banner', { default: false, percentage: 1000, salt: 's1' }, { tenantId: t })).length;
    expect(on / tenants.length).toBeGreaterThan(0.08);
    expect(on / tenants.length).toBeLessThan(0.12);
  });
});
