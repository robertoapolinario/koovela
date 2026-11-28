import { afterEach, describe, expect, it } from 'vitest';
import { currentTenant, redisKey } from '@koovela/platform-tenancy';
import { assertIsolation, clearIsolationCases, isolationCases, isolationTenants, registerIsolationCase, runIsolationMatrix, type IsolationCase } from './harness.ts';

// T052 — um caso registrado que vaza dado de B faz a suíte falhar; o controle B→B impede caso vazio.
afterEach(() => clearIsolationCases());

const store = new Map<string, string>();
/** Cache que respeita o prefixo do tenant (redisKey). */
const prefixed: IsolationCase<string> = {
  domain: 'demo',
  name: 'cache com prefixo',
  kind: 'cacheRead',
  seed: async () => {
    store.set(redisKey('profile', '1'), 'dado de B');
    return 'profile:1';
  },
  attempt: async () => ({ kind: 'cacheRead', value: store.get(redisKey('profile', '1')) }),
};
/** Cache que ignora o tenant: vaza. */
const leaking: IsolationCase<string> = {
  domain: 'demo',
  name: 'cache sem prefixo',
  kind: 'cacheRead',
  seed: async () => {
    store.set('profile:1', 'dado de B');
    return 'profile:1';
  },
  attempt: async (k) => ({ kind: 'cacheRead', value: store.get(k) }),
};
/** Endpoint que responde 404 sempre: não prova nada. */
const alwaysNotFound: IsolationCase = { domain: 'demo', name: 'sempre 404', kind: 'endpoint', seed: async () => 'x', attempt: async () => ({ kind: 'endpoint', status: 404 }) };
/** Endpoint correto: só o dono vê. */
const owned: IsolationCase<string> = {
  domain: 'demo',
  name: 'GET recurso',
  kind: 'endpoint',
  seed: async () => currentTenant() as string,
  attempt: async (owner) => ({ kind: 'endpoint', status: currentTenant() === owner ? 200 : 404 }),
};
/** Endpoint que devolve 403 em vez de 404: revela que o recurso existe. */
const forbidden: IsolationCase<string> = { ...owned, name: 'GET com 403', attempt: async (owner) => ({ kind: 'endpoint', status: currentTenant() === owner ? 200 : 403 }) };

describe('harness de isolamento', () => {
  it('A e B são sempre os mesmos tenants sintéticos, distintos', () => {
    const { a, b } = isolationTenants();
    expect(a.tenant_id).not.toBe(b.tenant_id);
    expect(isolationTenants()).toEqual({ a, b });
    expect(a.synthetic && b.synthetic).toBe(true);
  });

  it('casos corretos passam nos dois sentidos', async () => {
    registerIsolationCase(prefixed);
    registerIsolationCase(owned);
    const r = await runIsolationMatrix();
    expect(r.map((x) => `${x.case} ${x.direction} ${x.ok}`)).toEqual([
      'demo/cache com prefixo A→B true',
      'demo/cache com prefixo B→B true',
      'demo/GET recurso A→B true',
      'demo/GET recurso B→B true',
    ]);
    expect(() => assertIsolation(r)).not.toThrow();
  });

  it.each([
    [leaking, 'A→B', /vazou/],
    [alwaysNotFound, 'B→B', /controle não encontrou/],
    [forbidden, 'A→B', /vazou: HTTP 403/],
  ] as const)('caso %# (que vaza ou não prova nada) faz a suíte falhar', async (c, direction, detail) => {
    registerIsolationCase(c as IsolationCase);
    const r = await runIsolationMatrix();
    expect(r.find((x) => !x.ok)).toMatchObject({ direction, detail: expect.stringMatching(detail) });
    expect(() => assertIsolation(r)).toThrow(/isolamento violado/);
  });

  it('suíte sem casos falha; caso repetido é recusado', () => {
    expect(() => assertIsolation([])).toThrow(/sem casos/);
    registerIsolationCase(owned);
    expect(() => registerIsolationCase(owned)).toThrow(/repetido/);
    expect(isolationCases()).toHaveLength(1);
  });
});

describe('credenciais reais (spec 003, T062)', () => {
  it('emite JWT no formato do identity, validado pelo JWKS do harness', async () => {
    const { credentialIssuer } = await import('./credentials.ts');
    const { verifyAccess } = await import('@koovela/platform-authz');
    const issuer = credentialIssuer();
    const jwk = (await issuer.jwks()).keys[0]!;
    const c = await issuer.issue({ kind: 'staff', subject_id: '0190f0a1-0000-7000-8000-0000000000c1', tenant_id: '0190f0a1-0000-7000-8000-00000000000a' });
    expect(await verifyAccess(c.token, async () => jwk)).toMatchObject({ kind: 'staff', sub: c.subject_id, tid: c.tenant_id, sid: c.session_id });
  });
});
