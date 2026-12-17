import { afterEach, describe, expect, it, vi } from 'vitest';
import { migrateCommand, MIGRATE_HELP } from '../src/commands/migrate.ts';

// `migrate --defer-blocked-contracts`: passo de release antes da troca de versão (REQ-TEN-036).
afterEach(() => vi.restoreAllMocks());

const RUN = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e2a';
const summary = (over: object = {}) => ({ run_id: RUN, kind: 'apply', status: 'completed', canary: [], succeeded: 3, failed: 0, pending: 0, target: { payments: 7 }, ...over });
function fakeRunner(apply: () => Promise<unknown> = async () => summary()) {
  const calls: unknown[] = [];
  const runner = {
    globals: async () => [],
    plan: async () => ({ target: {}, canary: [], rest: 0, behind: 0, contractBlocks: [] }),
    apply: async (r: unknown) => {
      calls.push(r);
      return apply();
    },
    reprocess: async () => summary(),
    rollback: async () => summary(),
    close: async () => {},
  };
  return { open: async () => runner as never, calls };
}

describe('migrate --defer-blocked-contracts', () => {
  it('aparece na ajuda', () => {
    expect(MIGRATE_HELP).toContain('--defer-blocked-contracts');
  });

  it('passa a opção ao executor e informa a contract adiada', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const f = fakeRunner(async () => summary({ deferredContracts: [{ domain: 'payments', version: 8, name: '0008_relax_checkout_checks', behind: 50 }] }));
    expect(await migrateCommand(['--operator', 'deploy:2026.12.17-abc1234', '--defer-blocked-contracts'], f.open)).toBe(0);
    expect(f.calls).toEqual([{ operator: 'deploy:2026.12.17-abc1234', domain: undefined, injectFailureTenant: undefined, deferBlockedContracts: true }]);
    expect(log.mock.calls.map((c) => c[0]).join('\n')).toContain('⏸ contract payments/0008_relax_checkout_checks adiada: 50 tenant(s) abaixo da versão anterior');
  });

  it('sem a opção, não pede adiamento', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const f = fakeRunner();
    expect(await migrateCommand(['--operator', 'deploy-contract:2026.12.17-abc1234'], f.open)).toBe(0);
    expect((f.calls[0] as { deferBlockedContracts?: boolean }).deferBlockedContracts).toBeUndefined();
  });

  it('recusa valor e combinação com outra ação', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await migrateCommand(['--defer-blocked-contracts=sim'], fakeRunner().open)).toBe(1);
    expect(await migrateCommand(['--plan', '--defer-blocked-contracts'], fakeRunner().open)).toBe(1);
    expect(err.mock.calls.at(-1)?.[0]).toContain('--defer-blocked-contracts');
  });
});
