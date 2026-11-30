import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { startBusinessEnv, ownerOf, type BusinessEnv } from '../__tests__/business-env.ts';
import { acceptTerms, publishTermsDocument } from '../client-profile/terms.ts';
import { createBusiness, publishBusiness } from './business.ts';
import { markFromEvent, readinessOf } from './readiness.ts';

// T021 — publicar exige termos, serviço publicado e profissional com horário (data-model.md
// `tenancy_publication_readiness.terms_ok`, `tenancy_publication_readiness.has_published_service`,
// `tenancy_publication_readiness.has_professional_with_hours`); KYC e assinatura não bloqueiam (REQ-NEG-016).
let env: BusinessEnv;
let tenant: string;
beforeAll(async () => {
  env = await startBusinessEnv();
  tenant = await env.provision();
  await publishTermsDocument(env.spaces.platform, { documentType: 'terms', version: '1', url: 'https://koovela.com/termos/1', sha256: 'a'.repeat(64), effectiveAt: new Date(Date.now() - 1000) });
  await publishTermsDocument(env.spaces.platform, { documentType: 'privacy', version: '1', url: 'https://koovela.com/privacidade/1', sha256: 'b'.repeat(64), effectiveAt: new Date(Date.now() - 1000) });
}, 300_000);
afterAll(async () => env?.stop());

describe('prontidão de publicação', () => {
  it('só com os três requisitos; sem KYC só pagamento no local', async () => {
    const c = ownerOf(tenant);
    const deps = { platform: env.spaces.platform, tenant: env.spaces.tenant(tenant) };
    const b = await createBusiness(deps, c, { name: 'Clínica Sorriso', verticalCode: 'dentistry' });
    expect(b.price_display).toBe('never');
    await expect(publishBusiness(deps, c, b.business_id)).rejects.toMatchObject({ code: 'tenancy.publication_not_ready', status: 409 });
    for (const [type, sha] of [['terms', 'a'], ['privacy', 'b']] as const) await acceptTerms({ ...deps, crypto: env.crypto }, c, { documentType: type, version: '1', sha256: sha.repeat(64) });
    expect(await markFromEvent(deps.tenant, 'catalog.service.published.v1', b.business_id)).toBe(true);
    expect((await readinessOf(deps.tenant, b.business_id)).can_publish).toBe(false);
    // Evento de negócio de outro tenant (ou inexistente) não marca nada.
    expect(await markFromEvent(deps.tenant, 'workforce.professional.availability_set.v1', newId())).toBe(false);
    await markFromEvent(deps.tenant, 'workforce.professional.availability_set.v1', b.business_id);
    const r = await readinessOf(deps.tenant, b.business_id);
    expect(r).toMatchObject({ can_publish: true, payment_mode: 'on_site_only' });
    expect(r.requirements.find((x) => x.key === 'kyc_approved')).toEqual({ key: 'kyc_approved', state: 'optional', blocking: false });
    const pub = await publishBusiness(deps, c, b.business_id);
    expect(pub.state).toBe('published');
    expect(await env.spaces.platform.selectFrom('tenancy_slug_registry').select('state').where('slug', '=', 'clinica-sorriso').executeTakeFirstOrThrow()).toEqual({ state: 'active' });
  });
});
