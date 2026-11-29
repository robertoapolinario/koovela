import { describe, expect, it } from 'vitest';
import { ClientFlags, SAFE_VALUES } from './client.ts';
import { ServerFlags } from './server-provider.ts';
import type { FlagSnapshot } from './types.ts';

// T032 — sem Redis e sem `core`, vale o último valor conhecido; sem ele, o safe_value (REQ-FLG-006).
const T = '0190f0a1-0000-7000-8000-00000000000a';
const snap = (on: boolean): FlagSnapshot => ({
  version: on ? 'v2' : 'v1',
  environment: 'test',
  flags: {
    'platform.example_banner': { type: 'release', safe_value: false, client: true, state: 'active', config: { default: false, include: on ? [T] : [] } },
    'payments.checkout_kill': { type: 'kill_switch', safe_value: true, client: true, state: 'active', config: { default: true, kill_switch_off: !on } },
  },
});

describe('falha segura no servidor', () => {
  it('sem snapshot nenhum: safe_value', async () => {
    const f = new ServerFlags({ get: async () => Promise.reject(new Error('redis fora')) });
    await f.refresh();
    expect(f.isEnabled('platform.example_banner', { tenantId: T })).toBe(false);
    expect(f.isEnabled('payments.checkout_kill')).toBe(true);
  });

  it('Redis cai depois: continua o último valor conhecido', async () => {
    let up = true;
    const f = new ServerFlags({ get: async () => (up ? snap(true) : Promise.reject(new Error('redis fora'))) });
    await f.refresh();
    expect(f.isEnabled('platform.example_banner', { tenantId: T })).toBe(true);
    up = false;
    expect(await f.refresh()).toBe(false);
    expect(f.isEnabled('platform.example_banner', { tenantId: T })).toBe(true);
  });

  it('flag removida vale o safe_value', async () => {
    const s = snap(true);
    const f = new ServerFlags({ get: async () => ({ ...s, flags: { ...s.flags, 'platform.example_banner': { ...s.flags['platform.example_banner']!, state: 'removed' } } }) });
    await f.refresh();
    expect(f.isEnabled('platform.example_banner', { tenantId: T })).toBe(false);
  });
});

describe('falha segura no cliente', () => {
  it('sem rede e sem valor guardado: safe_value; com valor guardado: o guardado', async () => {
    const offline = async () => Promise.reject(new Error('sem rede'));
    const empty = new ClientFlags({ fetcher: offline });
    await empty.start();
    empty.stop();
    expect(empty.snapshot()).toEqual(SAFE_VALUES);
    let stored: string | null = JSON.stringify({ etag: 'e1', flags: { 'platform.example_banner': true } });
    const withSaved = new ClientFlags({ fetcher: offline, storage: { get: async () => stored, set: async (v) => void (stored = v) } });
    await withSaved.start();
    withSaved.stop();
    expect(withSaved.isEnabled('platform.example_banner')).toBe(true);
  });

  it('ETag: 304 não muda nada; 200 troca e guarda', async () => {
    const seen: (string | undefined)[] = [];
    let stored: string | null = null;
    let next: 'on' | 'same' = 'on';
    const f = new ClientFlags({
      fetcher: async (etag) => {
        seen.push(etag);
        return next === 'same' ? { status: 304 } : { status: 200, etag: 'e2', body: { version: 'v2', flags: { 'platform.example_banner': true } } };
      },
      storage: { get: async () => stored, set: async (v) => void (stored = v) },
    });
    let changes = 0;
    f.subscribe(() => changes++);
    await f.refresh();
    next = 'same';
    await f.refresh();
    expect(seen).toEqual([undefined, 'e2']);
    expect(changes).toBe(1);
    expect(JSON.parse(stored as unknown as string)).toMatchObject({ etag: 'e2' });
  });
});
