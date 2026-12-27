import { describe, expect, it } from 'vitest';
import { httpPorts } from './ports.ts';

type Call = { url: string; method: string; headers: Record<string, string>; body: string | undefined };
function server(status: number, body: unknown) {
  const calls: Call[] = [];
  const doFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body as string | undefined });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { calls, ports: httpPorts({ baseUrl: 'http://core', tokens: { identity: 'tok-i', tenancy: 'tok-t' }, fetch: doFetch }) };
}

describe('APIs internas dos outros domínios', () => {
  it('lê o consumidor no identity com a credencial dele', async () => {
    const s = server(200, { name: 'Ana Souza', pre_registered: false, phone: '+5511900000000' });
    expect(await s.ports.consumer('c1')).toMatchObject({ name: 'Ana Souza', pre_registered: false });
    expect(s.calls[0]).toMatchObject({ url: 'http://core/v1/internal/identity/consumers/contact', method: 'POST', body: '{"consumer_id":"c1"}' });
    expect(s.calls[0]?.headers.authorization).toBe('Bearer tok-i');
  });

  it('pergunta também se a pessoa é da equipe do tenant (US5)', async () => {
    const s = server(200, { name: 'Ana Souza', pre_registered: false, tenant_staff: true });
    expect((await s.ports.consumer('c1', 't1'))?.tenant_staff).toBe(true);
    expect(s.calls[0]?.body).toBe('{"consumer_id":"c1","tenant_id":"t1"}');
  });

  it('conta que não existe mais vira null; queda do serviço vira erro', async () => {
    expect(await server(404, {}).ports.consumer('c1')).toBeNull();
    await expect(server(500, {}).ports.businesses('t1')).rejects.toThrow('tenancy respondeu 500');
  });

  it('lê os negócios do tenant com o tenant no cabeçalho', async () => {
    const s = server(200, { items: [{ business_id: 'b1', health_restrictions: true }] });
    expect(await s.ports.businesses('t1')).toEqual([{ business_id: 'b1', health_restrictions: true }]);
    expect(s.calls[0]?.headers).toMatchObject({ 'x-tenant-id': 't1', authorization: 'Bearer tok-t' });
  });
});
