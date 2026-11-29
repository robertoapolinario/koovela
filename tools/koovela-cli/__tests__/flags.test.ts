import { afterEach, describe, expect, it, vi } from 'vitest';
import { flagsCommand } from '../src/commands/flags.ts';

// T040 — `pnpm koovela flags simulate <chave> --tenants N`.
afterEach(() => vi.restoreAllMocks());

describe('flags simulate', () => {
  it('com a regra na linha de comando: conta os tenants sintéticos ligados', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(await flagsCommand(['simulate', 'platform.example_banner', '--tenants', '1000', '--percentage', '2500', '--salt', 's'])).toBe(0);
    const line = log.mock.calls[0]?.[0] as string;
    const on = Number(/liga para (\d+) de 1000/.exec(line)?.[1]);
    expect(on).toBeGreaterThan(200);
    expect(on).toBeLessThan(300);
  });

  it('sem regra: usa o snapshot; sem snapshot, falha com orientação; chave desconhecida → 2', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await flagsCommand(['simulate', 'platform.example_banner', '--tenants', '10'], async () => ({ default: true }))).toBe(0);
    expect(await flagsCommand(['simulate', 'platform.example_banner', '--tenants', '10'], async () => undefined)).toBe(1);
    expect(await flagsCommand(['simulate', 'nao.existe'])).toBe(2);
    expect(err).toHaveBeenCalled();
  });
});
