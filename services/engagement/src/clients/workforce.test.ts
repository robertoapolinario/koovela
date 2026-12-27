import { expect, it } from 'vitest';
import { httpOwnProfessional } from './workforce.ts';

const HEADERS = { 'x-koovela-gateway-token': 'gw', 'x-koovela-actor': 'ator', 'x-koovela-roles': 'professional', cookie: 'sessao=1', 'x-tenant-id': 'do-cliente' };
const answer = (status: number, body: unknown = {}) => {
  const seen: Headers[] = [];
  const f = (async (_url: string, init: RequestInit) => (seen.push(new Headers(init.headers)), new Response(JSON.stringify(body), { status }))) as typeof fetch;
  return { seen, port: httpOwnProfessional({ baseUrl: 'http://core', fetch: f }) };
};

it('repassa só a identidade resolvida no gateway, com o tenant dela', async () => {
  const { seen, port } = answer(200, { professional_id: 'p1' });
  expect(await port.ownProfessionalId('t1', HEADERS)).toBe('p1');
  expect(Object.fromEntries(seen[0]!)).toEqual({ 'x-koovela-gateway-token': 'gw', 'x-koovela-actor': 'ator', 'x-koovela-roles': 'professional', 'x-tenant-id': 't1' });
});

it('quem não atende no negócio não é colaborador; falha da 007 é erro, e não "ninguém"', async () => {
  expect(await answer(404).port.ownProfessionalId('t1', HEADERS)).toBeNull();
  expect(await answer(403).port.ownProfessionalId('t1', HEADERS)).toBeNull();
  await expect(answer(500).port.ownProfessionalId('t1', HEADERS)).rejects.toThrow('workforce');
});
