import { describe, expect, it } from 'vitest';
import { httpPorts } from './ports.ts';

const tokens = { identity: 'ti', tenancy: 'tt', catalog: 'tc', scheduling: 'ts' };
const at = new Date('2027-01-10T18:00:00.000Z');

function stub(status: number, body: unknown = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { calls, ports: httpPorts({ baseUrl: 'http://core', tokens, fetch: f }) };
}

describe('leituras nas APIs internas', () => {
  it('cada domínio recebe a própria credencial e, quando é dado do negócio, o tenant', async () => {
    const { calls, ports } = stub(200, { items: [{ appointment_id: 'a', state: 'CONFIRMADO' }], name: 'Corte' });
    await ports.contact('c1');
    await ports.businesses('t1');
    expect(await ports.itemName({ tenantId: 't1', branchId: 'b1', itemKind: 'service', itemId: 's1', at })).toBe('Corte');
    await ports.itemName({ tenantId: 't1', branchId: 'b1', itemKind: 'combo', itemId: 'k1', at });
    expect(await ports.appointmentState('t1', 'a')).toBe('CONFIRMADO');
    expect(calls.map((c) => [new URL(c.url).pathname, (c.init.headers as Record<string, string>).authorization, (c.init.headers as Record<string, string>)['x-tenant-id']])).toEqual([
      ['/v1/internal/identity/consumers/contact', 'Bearer ti', undefined],
      ['/v1/internal/tenancy/businesses/summary', 'Bearer tt', 't1'],
      ['/v1/internal/catalog/services/s1/version', 'Bearer tc', 't1'],
      ['/v1/internal/catalog/combos/k1/plan', 'Bearer tc', 't1'],
      ['/v1/internal/scheduling/appointments/states', 'Bearer ts', 't1'],
    ]);
  });

  it('404 é "não existe"; outro erro interrompe o envio para tentar de novo', async () => {
    expect(await stub(404).ports.contact('c1')).toBeNull();
    await expect(stub(503).ports.contact('c1')).rejects.toThrow(/503/);
    await expect(httpPorts({ baseUrl: 'http://core', tokens: {} }).contact('c1')).rejects.toThrow(/credencial/);
  });
});
