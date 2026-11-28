import type { FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { currentTenant, lockKey, objectKey, redisKey, runWithTenantFromMessage, uuidToBin, type TenancyDb as ResolverDb } from '@koovela/platform-tenancy';
import { registerIsolationCase } from '@koovela/testing-isolation';

/**
 * Casos de isolamento do `tenancy` e do resolvedor (spec 002, T056; REQ-TEN-043/044): API interna,
 * consulta pelo resolvedor (com e sem gating), cache, lock, mensagem e objeto. Rodam em
 * `tenancy.isolation.int.test.ts` (pnpm test:isolation), com tenants A e B provisionados de verdade.
 */
export interface CatalogDb {
  catalog_category: { id: Buffer; name: string };
}

export interface TenancyIsolationDeps {
  /** `core` com o plugin do tenancy e o banco real. */
  readonly app: FastifyInstance;
  readonly serviceToken: string;
  /** Resolvedor do domínio de teste `catalog`, com credencial própria e gate. */
  readonly resolver: ResolverDb<CatalogDb>;
  /** Conexões para `GET_LOCK` (sem schema). */
  readonly locks: Kysely<unknown>;
  readonly probe: Kysely<unknown>;
  /** Stand-ins de Redis e do storage de objetos: o que importa aqui é a chave com o tenant. */
  readonly cache: Map<string, string>;
  readonly objects: Map<string, string>;
}

const value = (v: unknown) => ({ kind: 'cacheRead' as const, value: v });

export function registerTenancyIsolationCases(d: TenancyIsolationDeps): void {
  registerIsolationCase<string>({
    domain: 'tenancy',
    name: 'API interna GET /v1/internal/tenancy/tenants/{id} em nome de um tenant',
    kind: 'endpoint',
    seed: async (owner) => owner.tenant_id,
    attempt: async (id) => {
      const res = await d.app.inject({ method: 'GET', url: `/v1/internal/tenancy/tenants/${id}`, headers: { authorization: `Bearer ${d.serviceToken}`, 'x-tenant-id': currentTenant() as string } });
      return { kind: 'endpoint', status: res.statusCode };
    },
  });

  const seedCategory = async () => {
    const id = uuidToBin(newId());
    await d.resolver.forTenant().insertInto('catalog_category').values({ id, name: 'categoria de B' }).execute();
    return id;
  };
  registerIsolationCase<Buffer>({
    domain: 'tenancy',
    name: 'resolvedor forTenant: linha de outro schema',
    kind: 'cacheRead',
    seed: seedCategory,
    attempt: async (id) => value(await d.resolver.forTenant().selectFrom('catalog_category').select('name').where('id', '=', id).executeTakeFirst()),
  });
  registerIsolationCase<Buffer>({
    domain: 'tenancy',
    name: 'resolvedor forActiveTenant (com gating): linha de outro schema',
    kind: 'cacheRead',
    seed: seedCategory,
    attempt: async (id) => value(await (await d.resolver.forActiveTenant()).selectFrom('catalog_category').select('name').where('id', '=', id).executeTakeFirst()),
  });

  registerIsolationCase<null>({
    domain: 'tenancy',
    name: 'cache: chave com prefixo t:{tenant_id}',
    kind: 'cacheRead',
    seed: async () => {
      d.cache.set(redisKey('tenant', 'profile'), 'perfil de B');
      return null;
    },
    attempt: async () => value(d.cache.get(redisKey('tenant', 'profile'))),
  });

  registerIsolationCase<null>({
    domain: 'tenancy',
    name: 'lock: GET_LOCK com o tenant no nome',
    kind: 'cacheRead',
    seed: async () => {
      await sql`SELECT GET_LOCK(${lockKey('reindex')}, 5)`.execute(d.locks);
      return null;
    },
    attempt: async () => value((await sql<{ holder: number | null }>`SELECT IS_USED_LOCK(${lockKey('reindex')}) AS holder`.execute(d.probe)).rows[0]?.holder ?? undefined),
  });

  registerIsolationCase<Buffer>({
    domain: 'tenancy',
    name: 'mensagem: consumidor roda no tenant do envelope',
    kind: 'consumer',
    seed: seedCategory,
    attempt: async (id) => {
      // O envelope pega o tenant do contexto de quem publica (A ou B), nunca do recurso.
      const env = createEnvelope({ event_type: 'catalog.category.touched.v1', data: { id: id.toString('hex') }, correlation_id: newId(), actor: { type: 'system', id: 'isolation' } });
      const res = await runWithTenantFromMessage(env, () =>
        d.resolver.forTenant().updateTable('catalog_category').set({ name: 'tocada' }).where('id', '=', Buffer.from(env.data.id, 'hex')).executeTakeFirst(),
      );
      return { kind: 'consumer', applied: Number(res.numUpdatedRows) > 0 };
    },
  });

  registerIsolationCase<null>({
    domain: 'tenancy',
    name: 'objeto: chave tenants/{tenant_id}/…',
    kind: 'cacheRead',
    seed: async () => {
      d.objects.set(objectKey('exports', 'tenants.csv'), 'arquivo de B');
      return null;
    },
    attempt: async () => value(d.objects.get(objectKey('exports', 'tenants.csv'))),
  });
}
