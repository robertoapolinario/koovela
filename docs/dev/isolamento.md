# Suíte de isolamento de tenant

Origem: spec 002, US3 (REQ-TEN-043, REQ-TEN-044, REQ-TEN-045; SC-004; research R8).

A suíte de isolamento prova que **um tenant nunca alcança dado de outro**. Ela roda como portão de
merge próprio, o job `isolamento de tenant (A → B = 404)` do `.github/workflows/pr.yml`, exigido
pelo ruleset `infra/github/rulesets/main.json`.

```bash
pnpm test:isolation                        # tudo
pnpm --filter @koovela/<domínio> test:isolation   # só um domínio
```

## Como funciona

O harness (`@koovela/testing-isolation`) usa dois tenants sintéticos, **A** e **B**, sempre os
mesmos (gerador determinístico, `ISOLATION_SEED`). Cada caso registrado roda nos dois sentidos:

| Sentido | O `attempt` roda no contexto de | Tem que dar |
|---|---|---|
| `A→B` | A, tentando o recurso de B | não encontrado |
| `B→B` | B, o dono (controle) | encontrado |

O controle `B→B` é obrigatório. Um caso que nunca encontra nada não prova isolamento, e a suíte
falha. A suíte também falha se nenhum caso estiver registrado.

"Não encontrado", por tipo de caso:

| `kind` | O `attempt` devolve | Não encontrado | Encontrado |
|---|---|---|---|
| `endpoint` | `{ kind: 'endpoint', status }` | exatamente **404** (403 revela que o recurso existe e falha) | 2xx |
| `consumer` | `{ kind: 'consumer', applied }` | `applied = false` | `applied = true` |
| `cacheRead` | `{ kind: 'cacheRead', value }` | `undefined` ou `null` | qualquer outro valor |

Use `cacheRead` também para lock, objeto e consulta direta pelo resolvedor.

## Registrar os casos da sua spec

1. Crie `services/<domínio>/src/isolation.cases.ts`, com uma função que recebe as dependências
   reais (app Fastify, resolvedor, clientes) e chama `registerIsolationCase` para cada recurso:

   ```ts
   import { registerIsolationCase } from '@koovela/testing-isolation';

   export function registerCatalogIsolationCases(d: Deps): void {
     registerIsolationCase<string>({
       domain: 'catalog',
       name: 'GET /v1/catalog/services/{id}',
       kind: 'endpoint',
       seed: async () => createService(d),          // roda no contexto de B
       attempt: async (id) => {                      // roda no contexto de A, depois de B
         const res = await d.app.inject({ method: 'GET', url: `/v1/catalog/services/${id}`, headers: d.headersForCurrentTenant() });
         return { kind: 'endpoint', status: res.statusCode };
       },
     });
   }
   ```

2. Crie `services/<domínio>/src/<domínio>.isolation.int.test.ts`. No `beforeAll`, provisione A e B
   de verdade (`isolationTenants()` e `seedTenants(2, …, ISOLATION_SEED)`) e registre os casos.
   No teste, chame `assertIsolation(await runIsolationMatrix())`. O modelo é
   `services/tenancy/src/tenancy.isolation.int.test.ts`.

3. Adicione `"test:isolation": "vitest run --config ../../vitest.isolation.config.ts services/<domínio>"`
   ao `package.json` do domínio.

Arquivos `*.isolation.int.test.ts` ficam fora de `vitest.integration.config.ts` e rodam só em
`vitest.isolation.config.ts`.

## O que cada spec tem que cobrir

Um caso por superfície que guarda ou devolve dado de tenant:

- todo endpoint que recebe um id de recurso (leitura, alteração e remoção);
- todo consumidor de mensagem (o tenant vem do envelope, nunca do corpo);
- toda chave de cache (`redisKey`), lock (`lockKey`) e objeto (`objectKey`);
- toda consulta que não passa pelo resolvedor (deveria ser nenhuma).

Requisição de aplicação usa `forActiveTenant()`, que aplica o gating por estado (tabela do
`data-model.md` §3 da spec 002). `forTenant()` sem gating é só para o executor de migração, jobs de
operação e consumidores que precisam alcançar tenant suspenso.
