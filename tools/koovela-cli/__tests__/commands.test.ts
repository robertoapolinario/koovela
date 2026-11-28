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
    expect(await migrateCommand(['--help'])).toBe(0);
    expect(log).toHaveBeenCalledWith(TENANT_HELP);
    expect(log).toHaveBeenCalledWith(MIGRATE_HELP);
  });

  it('recusa subcomando ou opção desconhecida', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await tenantCommand(['apagar'])).toBe(1);
    expect(await migrateCommand(['--forcar'])).toBe(1);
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

// T047 — `migrate`: plano, apply, reprocessamento e rollback pelo orquestrador do tenancy.
describe('migrate', () => {
  const RUN = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e2a';
  const summary = (over: object = {}) => ({ run_id: RUN, kind: 'apply', status: 'completed', canary: [TENANT], succeeded: 3, failed: 0, pending: 0, target: { catalog: 2 }, ...over });
  function fakeRunner(over: Partial<Record<'plan' | 'apply' | 'reprocess' | 'rollback', (...a: unknown[]) => Promise<unknown>>> = {}) {
    const calls: unknown[][] = [];
    let closed = false;
    const rec = (name: string, impl: (...a: unknown[]) => Promise<unknown>) => async (...a: unknown[]) => {
      calls.push([name, ...a]);
      return impl(...a);
    };
    const runner = {
      globals: rec('globals', async () => [{ name: 'koovela_platform', owner_domain: 'shared', version: 4, applied: [{ domain: 'tenancy', name: '0002_x' }], adopted: ['platform/0001_pings_and_outbox'] }]),
      plan: rec('plan', over.plan ?? (async () => ({ target: { catalog: 2 }, canary: [TENANT], rest: 2, behind: 3, contractBlocks: [] }))),
      apply: rec('apply', over.apply ?? (async () => summary())),
      reprocess: rec('reprocess', over.reprocess ?? (async () => summary({ kind: 'reprocess' }))),
      rollback: rec('rollback', over.rollback ?? (async () => summary({ kind: 'rollback' }))),
      close: async () => void (closed = true),
    };
    return { open: async () => runner as never, calls, closed: () => closed };
  }

  it('sem opções aplica tudo e sai com 0 quando completed; fecha as conexões', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const f = fakeRunner();
    expect(await migrateCommand(['--operator', 'sre-ana'], f.open)).toBe(0);
    expect(f.calls).toEqual([['apply', { operator: 'sre-ana', domain: undefined, injectFailureTenant: undefined }]]);
    expect(log.mock.calls[0]?.[0]).toMatch(/✔ apply .*completed \(alvo catalog@2; canário 1; 3 ok, 0 com falha, 0 sem tentar\)/);
    expect(f.closed()).toBe(true);
  });

  it('falha isolada → saída 3 e o comando de reprocessamento', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = fakeRunner({ apply: async () => summary({ status: 'completed_with_failures', succeeded: 49, failed: 1 }) });
    expect(await migrateCommand(['--domain', 'catalog', '--inject-failure-tenant', TENANT], f.open)).toBe(3);
    expect(f.calls[0]).toEqual(['apply', { operator: 'cli', domain: 'catalog', injectFailureTenant: TENANT }]);
    expect(err.mock.calls.map((c) => c[0]).join('\n')).toContain(`pnpm koovela migrate --reprocess ${RUN}`);
  });

  it('--plan, --reprocess e --rollback chamam a ação certa', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const f = fakeRunner();
    expect(await migrateCommand(['--plan'], f.open)).toBe(0);
    expect(await migrateCommand(['--reprocess', RUN], f.open)).toBe(0);
    expect(await migrateCommand(['--rollback', RUN], f.open)).toBe(0);
    expect(f.calls.map((c) => c[0])).toEqual(['plan', 'reprocess', 'rollback']);
    expect(f.calls[1]?.[1]).toBe(RUN);
  });

  it('--globals migra só os espaços globais', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const f = fakeRunner();
    expect(await migrateCommand(['--globals'], f.open)).toBe(0);
    expect(f.calls.map((c) => c[0])).toEqual(['globals']);
    expect(log.mock.calls[0]?.[0]).toBe('✔ koovela_platform v4 (dono shared): platform/0001_pings_and_outbox adotada da 001, tenancy/0002_x');
  });

  it('canary_failed → saída 1', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = fakeRunner({ apply: async () => summary({ status: 'canary_failed', failed: 1, pending: 20 }) });
    expect(await migrateCommand([], f.open)).toBe(1);
  });

  it('recusa da trava ou do portão vira saída 1 com o code', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = fakeRunner({ apply: async () => Promise.reject(Object.assign(new Error('em andamento'), { code: 'tenancy.migration_run_in_progress' })) });
    expect(await migrateCommand([], f.open)).toBe(1);
    expect(err.mock.calls[0]?.[0]).toContain('tenancy.migration_run_in_progress');
    expect(f.closed()).toBe(true);
  });

  it('configuração ausente → saída 1 com a mensagem, sem stack', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await migrateCommand([], async () => Promise.reject(new Error('Configuração inválida: MYSQL_HOST (ausente ou inválida)')))).toBe(1);
    expect(err.mock.calls[0]?.[0]).toBe('✖ Configuração inválida: MYSQL_HOST (ausente ou inválida)');
  });

  it('valida as opções antes de abrir conexão', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = fakeRunner();
    expect(await migrateCommand(['--reprocess', 'abc'], f.open)).toBe(1);
    expect(await migrateCommand(['--plan', '--rollback', RUN], f.open)).toBe(1);
    expect(await migrateCommand(['--operator', 'ana@koovela.com'], f.open)).toBe(1);
    expect(await migrateCommand(['--domain'], f.open)).toBe(1);
    expect(f.calls).toEqual([]);
  });
});

// T062 — `tenant transition`: transição explícita pela API interna (quickstart §5).
describe('tenant transition', () => {
  const deps = (respond: (req: CoreRequest) => unknown) => {
    const calls: CoreRequest[] = [];
    const d: TenantDeps = { call: async <T,>(req: CoreRequest) => (calls.push(req), respond(req) as T), sleep: async () => {}, now: () => 42, timeoutMs: 1 };
    return { calls, d };
  };

  it('envia estado, motivo, código e chave; mostra o estado novo', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { calls, d } = deps(() => ({ state: 'suspended', state_reason: 'sre_request', domain_versions: {} }));
    expect(await tenantCommand(['transition', TENANT, '--to', 'suspended', '--reason', 'teste', '--code', 'sre_request', '--key', 'k9', '--operator', 'sre-ana'], d)).toBe(0);
    expect(calls[0]).toEqual({ method: 'POST', path: `/v1/internal/tenancy/tenants/${TENANT}/transitions`, body: { to_state: 'suspended', reason: 'teste', reason_code: 'sre_request' }, idempotencyKey: 'k9', operator: 'sre-ana' });
    expect(log.mock.calls[0]?.[0]).toBe(`✔ ${TENANT} suspended (sre_request)`);
  });

  it('transição proibida → saída 1 com o code', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { d } = deps(() => {
      throw new CoreError(409, 'tenancy.transition_not_allowed');
    });
    expect(await tenantCommand(['transition', TENANT, '--to', 'active', '--reason', 'teste'], d)).toBe(1);
    expect(err.mock.calls[0]?.[0]).toContain('tenancy.transition_not_allowed');
  });

  it.each([
    [['transition', TENANT, '--to', 'suspended']],
    [['transition', 'abc', '--to', 'suspended', '--reason', 'x']],
    [['transition', TENANT, '--to', 'migration_pending', '--reason', 'x']],
  ])('opção inválida %j → saída 1 sem chamar o core', async (argv) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { calls, d } = deps(() => ({}));
    expect(await tenantCommand(argv, d)).toBe(1);
    expect(calls).toEqual([]);
  });
});

// T067 — `tenant seed` e `tenant list` (REQ-TEN-060).
describe('tenant seed e list', () => {
  const ops = (over: Partial<{ seed: (ids: readonly string[], op: string) => Promise<unknown>; list: () => Promise<unknown> }> = {}) => {
    const calls: unknown[][] = [];
    let closed = 0;
    const o = {
      seed: async (ids: readonly string[], op: string) => (calls.push(['seed', ids, op]), over.seed ? over.seed(ids, op) : { created: ids.slice(1), existing: ids.slice(0, 1), failed: [] }),
      list: async () => (calls.push(['list']), over.list ? over.list() : [{ tenant_id: TENANT, state: 'active', state_reason: null, synthetic: true, domain_versions: { catalog: 2 } }]),
      close: async () => void closed++,
    };
    const d: TenantDeps = { call: async () => Promise.reject(new Error('sem core')), sleep: async () => {}, now: () => 0, timeoutMs: 1, openOps: async () => o as never };
    return { calls, d, closed: () => closed };
  };

  it('seed --count 50 garante os 50 primeiros tenants determinísticos', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { calls, d, closed } = ops();
    expect(await tenantCommand(['seed', '--count', '50', '--operator', 'deploy'], d)).toBe(0);
    const ids = calls[0]?.[1] as string[];
    expect(ids).toHaveLength(50);
    expect(new Set(ids).size).toBe(50);
    expect(calls[0]?.[2]).toBe('deploy');
    expect(log.mock.calls[0]?.[0]).toBe('✔ 49 criado(s), 1 já existia(m), 0 com falha (de 50)');
    expect(closed()).toBe(1);
    // A lista menor é o começo da maior (3 no local/CI ⊂ 50 em staging).
    await tenantCommand(['seed', '--count', '3'], d);
    expect(calls[1]?.[1]).toEqual(ids.slice(0, 3));
  });

  it('seed com falha ou recusado em produção → saída 1', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = ops({ seed: async (ids) => ({ created: [], existing: [], failed: ids }) });
    expect(await tenantCommand(['seed', '--count', '1'], failing.d)).toBe(1);
    const prod = ops({ seed: async () => Promise.reject(Object.assign(new Error('tenants sintéticos só em local, test e staging'), { code: 'tenancy.synthetic_forbidden' })) });
    expect(await tenantCommand(['seed', '--count', '3'], prod.d)).toBe(1);
    expect(err.mock.calls.at(-1)?.[0]).toContain('tenancy.synthetic_forbidden');
    expect(await tenantCommand(['seed', '--count', '0'], prod.d)).toBe(1);
  });

  it('list mostra estado, motivo e versões', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { d } = ops();
    expect(await tenantCommand(['list'], d)).toBe(0);
    expect(log.mock.calls[0]?.[0]).toMatch(new RegExp(`^${TENANT}  active .* sintético  catalog@2$`));
    expect(log.mock.calls.at(-1)?.[0]).toBe('1 tenant(s)');
  });
});
