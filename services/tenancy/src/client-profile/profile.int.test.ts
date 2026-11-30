import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { isEnvelope } from '@koovela/platform-crypto';
import { startBusinessEnv, ownerOf, type BusinessEnv } from '../__tests__/business-env.ts';
import { lookupCnpj } from './cnpj.ts';
import { getProfile, upsertProfile } from './profile.ts';
import { acceptTerms, publishTermsDocument, termsPending } from './terms.ts';

// T060 — CPF e CNPJ pelo dígito verificador, cifrados e com HMAC (`data-model.md` `tenancy_client_profile.document`,
// `tenancy_client_profile.person_type`, `tenancy_client_profile.fiscal_address`); CPF nunca sai; aceite com
// hash, versão, IP, aparelho e horário (SC-007); versão nova bloqueia até aceitar.
let env: BusinessEnv;
let tenant: string;
beforeAll(async () => {
  env = await startBusinessEnv();
  tenant = await env.provision();
  await env.spaces.tenant(tenant).insertInto('tenancy_client_profile').values({ tenant_id: Buffer.from(tenant.replace(/-/g, ''), 'hex'), person_type: null, document: null, document_hmac: null, legal_name: null, trade_name: null, fiscal_address: null, onboarding_path: 'solo', acquisition_ref: null }).execute();
}, 300_000);
afterAll(async () => env?.stop());

describe('cadastro do Cliente e termos', () => {
  it('CPF válido cifrado com HMAC; inválido recusado; documento nunca em claro', async () => {
    const owner = ownerOf(tenant);
    const deps = { tenant: env.spaces.tenant(tenant), crypto: env.crypto };
    await expect(upsertProfile(deps, owner, { personType: 'individual', document: '12345678900', legalName: 'Ana' })).rejects.toMatchObject({ code: 'tenancy.cpf_invalid' });
    const p = await upsertProfile(deps, owner, { personType: 'individual', document: '52998224725', legalName: 'Ana Souza', fiscalAddress: { cep: '01310100', number: '10' } });
    expect(p).toMatchObject({ person_type: 'individual', document_masked: '***.982.247-**', legal_name: 'Ana Souza' });
    const row = await env.spaces.tenant(tenant).selectFrom('tenancy_client_profile').selectAll().executeTakeFirstOrThrow();
    expect(isEnvelope(row.document)).toBe(true);
    expect(isEnvelope(row.fiscal_address)).toBe(true);
    expect(row.document_hmac?.equals(env.crypto.documentHmac('52998224725'))).toBe(true);
    expect((await getProfile(env.spaces.tenant(tenant), env.crypto, tenant)).fiscal_address).toEqual({ cep: '01310100', number: '10' });
  });

  it('CNPJ: só ele vai à BrasilAPI; CPF nunca sai', async () => {
    const urls: string[] = [];
    const f = (async (u: string) => (urls.push(u), new Response(JSON.stringify({ razao_social: 'Studio Bela LTDA', nome_fantasia: 'Studio Bela', cep: '01310-100', municipio: 'São Paulo', uf: 'SP' }), { status: 200 }))) as typeof fetch;
    expect(await lookupCnpj('11.222.333/0001-81', { baseUrl: 'https://brasilapi.test', fetch: f })).toMatchObject({ legal_name: 'Studio Bela LTDA', address: { cep: '01310100' } });
    await expect(lookupCnpj('52998224725', { baseUrl: 'https://brasilapi.test', fetch: f })).rejects.toMatchObject({ code: 'tenancy.cnpj_invalid' });
    expect(urls).toEqual(['https://brasilapi.test/api/cnpj/v1/11222333000181']);
  });

  it('aceite com hash, versão, pessoa, IP e aparelho cifrados e horário; versão nova volta a pedir aceite', async () => {
    const owner = ownerOf(tenant, { accountId: newId() });
    const tdb = env.spaces.tenant(tenant);
    await publishTermsDocument(env.spaces.platform, { documentType: 'terms', version: '1', url: 'https://koovela.com/termos/1', sha256: 'c'.repeat(64), effectiveAt: new Date(Date.now() - 1000) });
    expect(await termsPending(env.spaces.platform, tdb)).toBe(true);
    await expect(acceptTerms({ platform: env.spaces.platform, tenant: tdb, crypto: env.crypto }, owner, { documentType: 'terms', version: '1', sha256: 'd'.repeat(64) })).rejects.toMatchObject({ code: 'tenancy.terms_hash_mismatch' });
    await acceptTerms({ platform: env.spaces.platform, tenant: tdb, crypto: env.crypto }, owner, { documentType: 'terms', version: '1', sha256: 'c'.repeat(64) });
    expect(await termsPending(env.spaces.platform, tdb)).toBe(false);
    const a = await tdb.selectFrom('tenancy_terms_acceptance').selectAll().executeTakeFirstOrThrow();
    expect(a).toMatchObject({ document_type: 'terms', version: '1', document_sha256: 'c'.repeat(64) });
    expect(env.crypto.open('tenancy_terms_acceptance.ip', a.ip)).toBe('203.0.113.7');
    expect(env.crypto.open('tenancy_terms_acceptance.device', a.device)).toBe('Teste/1.0');
    expect(a.accepted_at).toBeInstanceOf(Date);
    await publishTermsDocument(env.spaces.platform, { documentType: 'terms', version: '2', url: 'https://koovela.com/termos/2', sha256: 'e'.repeat(64), effectiveAt: new Date(Date.now() - 500) });
    expect(await termsPending(env.spaces.platform, tdb)).toBe(true);
  });
});
