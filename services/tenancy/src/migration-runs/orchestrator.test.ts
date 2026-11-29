import { describe, expect, it } from 'vitest';
import { canarySize, migrationLockName, splitCanary, targetOf, type TenantRow } from './orchestrator.ts';
import { describeFailure } from './tenant-result.ts';

// T036/T037 — regras puras do orquestrador.
describe('canário (data-model.md migration_run.canary_size; REQ-TEN-034)', () => {
  it.each([
    [0, 0],
    [1, 1],
    [19, 1],
    [20, 1],
    [21, 2],
    [40, 2],
    [50, 3],
    [500, 25],
  ])('%i ativos → %i', (active, size) => expect(canarySize(active)).toBe(size));

  it('o canário sai só dos ativos; os demais estados vão no resto', () => {
    const t = (n: number, state: TenantRow['state']): TenantRow => ({ tenantId: `t${n}`, schema: `t_${n}`, state });
    const tenants = [t(1, 'suspended'), t(2, 'active'), t(3, 'migration_pending'), t(4, 'active'), t(5, 'archived')];
    const { canary, rest } = splitCanary(tenants);
    expect(canary.map((x) => x.tenantId)).toEqual(['t2']);
    expect(rest.map((x) => x.tenantId)).toEqual(['t1', 't3', 't4', 't5']);
  });

  it('alvo = última versão de cada domínio; trava por ambiente', () => {
    const m = (domain: string, version: number) => ({ domain, version }) as Parameters<typeof targetOf>[0][number];
    expect(targetOf([m('catalog', 1), m('catalog', 3), m('booking', 2)])).toEqual({ catalog: 3, booking: 2 });
    expect(migrationLockName('staging')).toBe('koovela:migration:staging');
  });
});

describe('erro sem valores de linha (data-model.md migration_tenant_result.error_detail)', () => {
  it('guarda código, posição, errno e sqlstate; nunca a mensagem do banco', () => {
    const e = Object.assign(new Error("Duplicate entry 'SEGREDO-123' for key 'catalog_category.PRIMARY'"), { code: 'ER_DUP_ENTRY', errno: 1062, sqlState: '23000' });
    const at = { domain: 'catalog', name: '0003_seed', version: 3, phase: 'expand' } as Parameters<typeof describeFailure>[1];
    const f = describeFailure(e, at, 'catalog');
    expect(f).toEqual({ domain: 'catalog', version: 3, code: 'er_dup_entry', detail: 'migration=catalog/0003_seed; phase=expand; errno=1062; sqlstate=23000' });
    expect(JSON.stringify(f)).not.toContain('SEGREDO');
  });

  it('código fora do padrão vira "error"', () => {
    expect(describeFailure({ code: "x'; DROP" }, undefined, 'catalog')).toMatchObject({ code: 'error', detail: 'migration=-', version: 0 });
  });
});
