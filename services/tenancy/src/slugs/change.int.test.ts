import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readAuditOutbox } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { startBusinessEnv, ownerOf, type BusinessEnv } from '../__tests__/business-env.ts';
import { createBusiness, publishBusiness, updateBusiness } from '../business/business.ts';
import { markFromEvent, markTerms } from '../business/readiness.ts';
import { syncBusinessSlugs } from '../business-consumers.ts';
import { checkSlug, reserveSlug } from './registry.ts';
import { supportChangeSlug } from './support-change.ts';

// T037 — depois de publicado só o Suporte troca; o antigo vira `redirect` (301) ou `blocked`; nunca é
// reutilizado (data-model.md `tenancy_slug_registry.state`, `tenancy_slug_registry.redirect_to`; SC-003).
let env: BusinessEnv;
let tenant: string;
beforeAll(async () => {
  env = await startBusinessEnv();
  tenant = await env.provision();
}, 300_000);
afterAll(async () => env?.stop());

const support = () => ({ accountId: newId(), profile: 'support' as const, ip: '10.1.2.3', requestId: newId(), correlationId: newId() });

async function published(name: string, droppedKeys?: string[]) {
  const owner = ownerOf(tenant);
  const deps = {
    platform: env.spaces.platform,
    projections: env.spaces.projections,
    tenant: env.spaces.tenant(tenant),
    ...(droppedKeys ? { dropSlugCache: async (keys: string[]) => void droppedKeys.push(...keys) } : {}),
  };
  const b = await createBusiness(deps, owner, { name, verticalCode: 'nails' });
  await markTerms(deps.tenant, true);
  await markFromEvent(deps.tenant, 'catalog.service.published.v1', b.business_id);
  await markFromEvent(deps.tenant, 'workforce.professional.availability_set.v1', b.business_id);
  await publishBusiness(deps, owner, b.business_id);
  return { b, owner, deps };
}

describe('troca de slug', () => {
  it('Proprietário não troca depois de publicado; Suporte troca com justificativa e trilha; antigo redireciona e não volta', async () => {
    const dropped: string[] = [];
    const { b, owner, deps } = await published('Studio Antigo', dropped);
    const immediate = await env.spaces.projections.selectFrom('tenancy_business_slug').select(['state', 'redirect_to']).where('slug', '=', 'studio-antigo').executeTakeFirstOrThrow();
    expect(immediate).toEqual({ state: 'active', redirect_to: null });
    expect(dropped).toEqual(['slug:studio-antigo']);
    await expect(updateBusiness(deps, owner, b.business_id, { slug: 'studio-novo' })).rejects.toMatchObject({ code: 'tenancy.slug_locked', status: 409 });
    await expect(supportChangeSlug({ spaces: env.spaces }, support(), { oldSlug: 'studio-antigo', newSlug: 'studio-novo', justification: 'curta' })).rejects.toMatchObject({ code: 'tenancy.justification_required' });
    const r = await supportChangeSlug({ spaces: env.spaces }, support(), { oldSlug: 'studio-antigo', newSlug: 'studio-novo', justification: 'Pedido do Proprietário, chamado 123' });
    expect(r).toEqual({ old_slug: 'studio-antigo', new_slug: 'studio-novo', old_state: 'redirect' });
    await syncBusinessSlugs(env.spaces, b.business_id);
    const proj = await env.spaces.projections.selectFrom('tenancy_business_slug').select(['slug', 'state', 'redirect_to']).orderBy('slug').execute();
    expect(proj).toEqual(expect.arrayContaining([{ slug: 'studio-antigo', state: 'redirect', redirect_to: 'studio-novo' }, { slug: 'studio-novo', state: 'active', redirect_to: null }]));
    await expect(reserveSlug(env.spaces.platform, { slug: 'studio-antigo', tenantId: newId(), businessId: newId() })).rejects.toMatchObject({ code: 'tenancy.slug_taken' });
    const trail = (await readAuditOutbox(env.spaces.platform, 'tenancy')).filter((a) => a.action === 'slug.change_by_support');
    expect(trail[0]).toMatchObject({ category: 'support', justification: 'Pedido do Proprietário, chamado 123', details: { old_slug: 'studio-antigo', new_slug: 'studio-novo' } });
  });

  it('marca de terceiro retirada: antigo fica `blocked`, sem redirecionar, e nunca é reservado de novo', async () => {
    const { b } = await published('Marca Famosa');
    await supportChangeSlug({ spaces: env.spaces }, support(), { oldSlug: 'marca-famosa', newSlug: 'studio-da-ana', justification: 'Denúncia de uso de marca de terceiro', blockOld: true });
    await syncBusinessSlugs(env.spaces, b.business_id);
    const p = await env.spaces.projections.selectFrom('tenancy_business_slug').select(['state', 'redirect_to']).where('slug', '=', 'marca-famosa').executeTakeFirstOrThrow();
    expect(p).toEqual({ state: 'blocked', redirect_to: null });
    expect(await checkSlug(env.spaces.platform, 'marca-famosa')).toMatchObject({ available: false, reason: 'taken' });
  });
});
