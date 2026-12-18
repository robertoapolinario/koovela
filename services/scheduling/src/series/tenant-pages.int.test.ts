import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { listAllTenantIdsFromSchemata, listTenantIdsFromSchemata } from '../events.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({});
});
afterAll(async () => env?.stop());

describe('jobs das séries percorrem todos os tenants (T039: 500 tenants)', () => {
  it('a listagem em páginas devolve todos os tenants, além do tamanho da página', async () => {
    const created = [await env.provision(), await env.provision(), await env.provision()];
    const firstPage = await listTenantIdsFromSchemata(2, 0, env.spaces);
    expect(firstPage).toHaveLength(2);
    const all = await listAllTenantIdsFromSchemata(env.spaces, 2);
    for (const id of created) expect(all).toContain(id);
    expect(new Set(all).size).toBe(all.length);
  });
});
