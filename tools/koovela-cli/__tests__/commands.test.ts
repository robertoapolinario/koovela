import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseArgs } from '../src/commands/args.ts';
import { migrateCommand, MIGRATE_HELP } from '../src/commands/migrate.ts';
import { tenantCommand, TENANT_HELP } from '../src/commands/tenant.ts';

// T023 — subcomandos base `tenant` e `migrate`, com --help.
afterEach(() => vi.restoreAllMocks());

describe('CLI tenant e migrate', () => {
  it('lê flags com valor, com = e sem valor', () => {
    expect(parseArgs(['provision', '--tenant-id', 'x', '--key=k', '--time'])).toEqual({ positional: ['provision'], flags: { 'tenant-id': 'x', key: 'k', time: true } });
  });

  it('--help mostra os subcomandos e sai com 0', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(tenantCommand(['--help'])).toBe(0);
    expect(migrateCommand(['--help'])).toBe(0);
    expect(log).toHaveBeenCalledWith(TENANT_HELP);
    expect(log).toHaveBeenCalledWith(MIGRATE_HELP);
  });

  it('recusa subcomando ou opção desconhecida', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(tenantCommand(['apagar'])).toBe(1);
    expect(migrateCommand(['--forcar'])).toBe(1);
  });

  it('subcomando previsto indica a tarefa que o implementa', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(tenantCommand(['provision', '--tenant-id', 'x', '--key', 'k'])).toBe(2);
    expect(err.mock.calls[0]?.[0]).toMatch(/T034/);
  });
});
