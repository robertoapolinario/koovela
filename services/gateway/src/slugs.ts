import type { Redis } from 'ioredis';
import { binToUuid, createTenancyDb, globalKey } from '@koovela/platform-tenancy';
import type { SlugTarget } from './plugins/tenant-resolution.ts';

/**
 * Slug → tenant pela projeção `koovela_projections.tenancy_business_slug` (spec 003, T060/T061;
 * spec 005 data-model §3), com a credencial do gateway (só leitura) e cache de 5 min no Redis
 * (`slug:{slug}`). Slug inexistente também é guardado (como `null`) para não martelar o banco.
 */
interface ProjectionsDb {
  tenancy_business_slug: { slug: string; tenant_id: Buffer; state: SlugTarget['state']; redirect_to: string | null };
}

export const SLUG_CACHE_SECONDS = 300;

export function slugLookup(redis: Pick<Redis, 'get' | 'set'>) {
  let db: ReturnType<ReturnType<typeof createTenancyDb<ProjectionsDb>>['global']> | undefined;
  return async (slug: string): Promise<SlugTarget | undefined> => {
    const cached = await redis.get(globalKey('slug', slug)).catch(() => null);
    if (cached) return (JSON.parse(cached) as SlugTarget | null) ?? undefined;
    db ??= createTenancyDb<ProjectionsDb>({ domain: 'gateway' }).global('koovela_projections');
    const row = await db.selectFrom('tenancy_business_slug').select(['tenant_id', 'state', 'redirect_to']).where('slug', '=', slug).executeTakeFirst();
    const target = row ? { tenant_id: binToUuid(row.tenant_id), state: row.state, redirect_to: row.redirect_to } : null;
    await redis.set(globalKey('slug', slug), JSON.stringify(target), 'EX', SLUG_CACHE_SECONDS).catch(() => undefined);
    return target ?? undefined;
  };
}
