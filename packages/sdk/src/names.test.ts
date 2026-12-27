import { afterEach, expect, it, vi } from 'vitest';
import { loadItemNames, loadProfessionalNames } from './names.ts';

afterEach(() => vi.unstubAllGlobals());

function api(answers: Record<string, unknown>) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const u = new URL(String(input), 'http://api.test');
    calls.push(u.pathname + u.search);
    const body = answers[`${u.pathname}#${u.searchParams.get('cursor') ?? ''}`];
    return new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 500, headers: { 'content-type': 'application/json' } });
  });
  return calls;
}

it('junta serviços e combos de todas as páginas', async () => {
  api({
    '/v1/tenant/catalog/services#': { items: [{ service_id: 's1', name: 'Corte' }], next_cursor: 's1' },
    '/v1/tenant/catalog/services#s1': { items: [{ service_id: 's2', name: 'Barba' }], next_cursor: null },
    '/v1/tenant/catalog/combos#': { items: [{ combo_id: 'c1', name: 'Corte + Barba' }], next_cursor: null },
  });
  expect(await loadItemNames()).toEqual({ s1: 'Corte', s2: 'Barba', c1: 'Corte + Barba' });
});

it('uma página que falha não derruba as outras', async () => {
  const calls = api({ '/v1/tenant/professionals#': { items: [{ professional_id: 'p1', display_name: 'Júlia Ramos' }], next_cursor: 'p1' } });
  expect(await loadProfessionalNames()).toEqual({ p1: 'Júlia Ramos' });
  expect(calls[0]).toContain('include_inactive=true');
  expect(calls).toHaveLength(2);
});
