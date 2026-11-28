import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseArgs } from '../src/commands/args.ts';
import { migrateCommand, MIGRATE_HELP } from '../src/commands/migrate.ts';
import type { CoreRequest } from '../src/commands/core-client.ts';
import { CoreError } from '../src/commands/core-client.ts';
import { tenantCommand, TENANT_HELP, type TenantDeps } from '../src/commands/tenant.ts';

// T023 — subcomandos base `tenant` e `migrate`, com --help.
afterEach(() => vi.restoreAllMocks());

describe('CLI tenant e migrate', () => {
  it('lê flags com valor, com = e sem valor', () => {
    expect(parseArgs(['provision', '--tenant-id', 'x', '--key=k', '--time'])).toEqual({ positional: ['provision'], flags: { 'tenant-id': 'x', key: 'k', time: true } });
  });

  it('--help mostra os subcomandos e sai com 0', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await tenantCommand(['--help'])).toBe(0);
    expect(migrateCommand(['--help'])).toBe(0);
    expect(log).toHaveBeenCalledWith(TENANT_HELP);
    expect(log).toHaveBeenCalledWith(MIGRATE_HELP);
  });

  it('recusa subcomando ou opção desconhecida', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await tenantCommand(['apagar'])).toBe(1);
    expect(migrateCommand(['--forcar'])).toBe(1);
  });

  it('subcomando previsto indica a tarefa que o implementa', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await tenantCommand(['restore', 'x', '--point', 'y'])).toBe(2);
    expect(err.mock.calls[0]?.[0]).toMatch(/T079/);
  });
});

// T034 — `tenant provision`: pede pela API interna e acompanha até active ou provisioning_failed.
const TENANT = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f';
function fakeCore(states: string[], reason: string | null = null) {
  const calls: CoreRequest[] = [];
  let clock = 0;
  const deps: TenantDeps = {
    call: async <T,>(req: CoreRequest) => {
      calls.push(req);
      if (req.method === 'POST') return { request_id: 'r-1', status: 'pending' } as T;
      const state = states.shift() ?? 'provisioning';
      return { state, state_reason: reason, domain_versions: { catalog: 2 } } as T;
    },
    sleep: async () => {
      clock += 1000;
    },
    now: () => clock,
    timeoutMs: 5000,
  };
  return { calls, deps };
}

describe('tenant provision', () => {
  it('pede com a chave e espera active, mostrando o tempo', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { calls, deps } = fakeCore(['provisioning', 'active']);
    expect(await tenantCommand(['provision', '--tenant-id', TENANT, '--key', 'k1', '--time', '--operator', 'sre-ana'], deps)).toBe(0);
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/v1/internal/tenancy/tenants', idempotencyKey: 'k1', operator: 'sre-ana', body: { tenant_id: TENANT, synthetic: false } });
    expect(log.mock.calls.at(-1)?.[0]).toBe(`✔ ${TENANT} active em 1.0 s (catalog@2)`);
  });

  it('--inject-failure vai no cabeçalho; provisioning_failed sai com 1', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { calls, deps } = fakeCore(['provisioning_failed'], 'grants:provisioning_injected_failure');
    expect(await tenantCommand(['provision', '--tenant-id', TENANT, '--key', 'k2', '--inject-failure', '3'], deps)).toBe(1);
    expect(calls[0]?.headers).toEqual({ 'x-koovela-inject-failure': '3' });
    expect(err.mock.calls[0]?.[0]).toMatch(/provisioning_failed \(grants:provisioning_injected_failure\)/);
  });

  it('para no tempo limite', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { deps } = fakeCore([]);
    expect(await tenantCommand(['provision', '--tenant-id', TENANT, '--key', 'k3'], deps)).toBe(1);
  });

  it('exige --tenant-id e --key; erro do core sai com 1 e o código', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await tenantCommand(['provision', '--key', 'k'])).toBe(1);
    const deps = { ...fakeCore([]).deps, call: async () => { throw new CoreError(409, 'tenancy.transition_not_allowed'); } };
    expect(await tenantCommand(['provision', '--tenant-id', TENANT, '--key', 'k'], deps)).toBe(1);
    expect(err.mock.calls.at(-1)?.[0]).toMatch(/409 \(tenancy.transition_not_allowed\)/);
  });
});
