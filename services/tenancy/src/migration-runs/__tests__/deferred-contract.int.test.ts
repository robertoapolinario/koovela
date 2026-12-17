import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { planMigrations, runMigrations, withoutBlockedContracts } from '../orchestrator.ts';
import { columnMigration, startMigrationEnv, type MigrationEnv } from './migration-env.ts';

// Contract adiada no release (REQ-TEN-036): a `expand` e a `contract` que depende dela chegam no
// mesmo release. Antes da troca de versão, a execução com `deferBlockedContracts` aplica só até a
// `expand`; depois da troca, a execução completa roda a `contract` com 100% dos tenants na versão
// nova. O portão continua o mesmo nas duas execuções.
let env: MigrationEnv;
let ids: string[];
const x3 = columnMigration(3, 'x3', 'expand', 'add');
const drop4 = columnMigration(4, 'note', 'contract', 'drop');
const x5 = columnMigration(5, 'x5', 'expand', 'add');

beforeAll(async () => {
  env = await startMigrationEnv();
  ids = await env.seed(3);
});
afterAll(async () => env?.stop());

describe('contract adiada para depois da troca de versão', () => {
  it('corta só o domínio bloqueado, a partir da própria contract', () => {
    const all = [...env.catalog, x3, drop4, x5];
    expect(withoutBlockedContracts(all, [{ domain: 'catalog', version: 4, name: '0004_drop_note', behind: 3 }]).map((m) => m.version)).toEqual([1, 2, 3]);
    expect(withoutBlockedContracts(all, []).map((m) => m.version)).toEqual([1, 2, 3, 4, 5]);
  });

  it('sem a opção, a execução continua recusada pelo portão', async () => {
    const migrations = [...env.catalog, x3, drop4, x5];
    await expect(runMigrations(env.deps({ migrations }))).rejects.toMatchObject({ code: 'tenancy.contract_gate_blocked', status: 409 });
    for (const id of ids) expect(await env.versionOf(id)).toBe(1);
  });

  it('com a opção, aplica até a expand anterior e informa a contract adiada', async () => {
    const migrations = [...env.catalog, x3, drop4, x5];
    const run = await runMigrations(env.deps({ migrations }), { deferBlockedContracts: true });
    expect(run).toMatchObject({ status: 'completed', target: { catalog: 3 }, succeeded: 3, failed: 0 });
    expect(run.deferredContracts).toEqual([{ domain: 'catalog', version: 4, name: '0004_drop_note', behind: 3 }]);
    for (const id of ids) {
      expect(await env.versionOf(id)).toBe(3);
      expect(await env.columnsOf(id, 'catalog_service')).toEqual(expect.arrayContaining(['note', 'x3']));
    }
  });

  it('a execução seguinte, completa, passa no portão e roda a contract e o resto', async () => {
    const migrations = [...env.catalog, x3, drop4, x5];
    expect((await planMigrations(env.deps({ migrations }))).contractBlocks).toEqual([]);
    const run = await runMigrations(env.deps({ migrations }));
    expect(run).toMatchObject({ status: 'completed', target: { catalog: 5 }, succeeded: 3 });
    expect(run.deferredContracts).toBeUndefined();
    for (const id of ids) {
      expect(await env.versionOf(id)).toBe(5);
      const cols = await env.columnsOf(id, 'catalog_service');
      expect(cols).not.toContain('note');
      expect(cols).toEqual(expect.arrayContaining(['x3', 'x5']));
    }
  });

  it('sem nada bloqueado, a opção não muda a execução', async () => {
    const run = await runMigrations(env.deps({ migrations: [...env.catalog, x3, drop4, x5] }), { deferBlockedContracts: true });
    expect(run.status).toBe('completed');
    expect(run.deferredContracts).toBeUndefined();
    for (const id of ids) expect(await env.versionOf(id)).toBe(5);
  });
});
