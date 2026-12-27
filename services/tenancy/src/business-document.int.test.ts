import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { newId } from '@koovela/platform-outbox';
import { businessApi } from './business-api.ts';
import { createBusiness } from './business/business.ts';
import { upsertProfile } from './client-profile/profile.ts';
import { businessRoutes } from './http/business.ts';
import { ownerOf, startBusinessEnv, type BusinessEnv } from './__tests__/business-env.ts';

const SVC = 'svc-tenancy-doc-test';
let env: BusinessEnv;
let app: FastifyInstance;

beforeAll(async () => {
  env = await startBusinessEnv();
  app = Fastify({ genReqId: () => newId() });
  await app.register(businessRoutes, {
    api: businessApi({ spaces: env.spaces, crypto: async () => env.crypto, geocoder: env.geocoder, purge: async () => undefined, env: 'test' }),
    gatewayToken: () => undefined,
    serviceToken: () => SVC,
  });
}, 180_000);

afterAll(async () => {
  await app?.close();
  await env?.stop();
});

describe('rota interna de documento do negócio (spec 020 / D73)', () => {
  it('devolve CNPJ formatado para PJ, CPF mascarado ***.456.789-** para PF (sem CPF completo) e has_document=false sem documento', async () => {
    const pjTenant = await env.provision();
    await env.spaces.tenant(pjTenant).insertInto('tenancy_client_profile').values({ tenant_id: uuidToBin(pjTenant), person_type: null, document: null, document_hmac: null, legal_name: null, trade_name: null, fiscal_address: null, onboarding_path: 'network', acquisition_ref: null }).execute();
    await upsertProfile({ tenant: env.spaces.tenant(pjTenant), crypto: env.crypto }, ownerOf(pjTenant), {
      personType: 'company',
      document: '11222333000181',
      legalName: 'Clínica Luz LTDA',
    });
    const pjBiz = await createBusiness(
      { platform: env.spaces.platform, tenant: env.spaces.tenant(pjTenant) },
      ownerOf(pjTenant),
      { name: 'Clínica Luz', verticalCode: 'nails' },
    );

    const pjRes = await app.inject({
      method: 'GET',
      url: `/v1/internal/tenancy/businesses/${pjBiz.business_id}/document`,
      headers: { authorization: `Bearer ${SVC}`, [TENANT_HEADER]: pjTenant },
    });
    expect(pjRes.statusCode).toBe(200);
    expect(pjRes.json()).toEqual({
      business_id: pjBiz.business_id,
      name: 'Clínica Luz',
      person_type: 'company',
      document_formatted: 'CNPJ 11.222.333/0001-81',
      has_document: true,
    });

    const pfTenant = await env.provision();
    await env.spaces.tenant(pfTenant).insertInto('tenancy_client_profile').values({ tenant_id: uuidToBin(pfTenant), person_type: null, document: null, document_hmac: null, legal_name: null, trade_name: null, fiscal_address: null, onboarding_path: 'solo', acquisition_ref: null }).execute();
    await upsertProfile({ tenant: env.spaces.tenant(pfTenant), crypto: env.crypto }, ownerOf(pfTenant), {
      personType: 'individual',
      document: '52998224725',
      legalName: 'Maria Clara Souza',
    });
    const pfBiz = await createBusiness(
      { platform: env.spaces.platform, tenant: env.spaces.tenant(pfTenant) },
      ownerOf(pfTenant),
      { name: 'Studio Clara', verticalCode: 'nails' },
    );

    const pfRes = await app.inject({
      method: 'GET',
      url: `/v1/internal/tenancy/businesses/${pfBiz.business_id}/document`,
      headers: { authorization: `Bearer ${SVC}`, [TENANT_HEADER]: pfTenant },
    });
    expect(pfRes.statusCode).toBe(200);
    expect(pfRes.json()).toEqual({
      business_id: pfBiz.business_id,
      name: 'Studio Clara',
      person_type: 'individual',
      document_formatted: 'CPF ***.982.247-**',
      has_document: true,
    });
    expect(pfRes.body).not.toContain('52998224725');
    expect(pfRes.body).not.toContain('529.982.247-25');

    const emptyTenant = await env.provision();
    const emptyBiz = await createBusiness(
      { platform: env.spaces.platform, tenant: env.spaces.tenant(emptyTenant) },
      ownerOf(emptyTenant),
      { name: 'Sem Doc', verticalCode: 'nails' },
    );
    const emptyRes = await app.inject({
      method: 'GET',
      url: `/v1/internal/tenancy/businesses/${emptyBiz.business_id}/document`,
      headers: { authorization: `Bearer ${SVC}`, [TENANT_HEADER]: emptyTenant },
    });
    expect(emptyRes.statusCode).toBe(200);
    expect(emptyRes.json()).toEqual({
      business_id: emptyBiz.business_id,
      name: 'Sem Doc',
      person_type: null,
      document_formatted: null,
      has_document: false,
    });

    const wrongTenant = await app.inject({
      method: 'GET',
      url: `/v1/internal/tenancy/businesses/${pjBiz.business_id}/document`,
      headers: { authorization: `Bearer ${SVC}`, [TENANT_HEADER]: pfTenant },
    });
    expect(wrongTenant.statusCode).toBe(404);

    const noAuth = await app.inject({
      method: 'GET',
      url: `/v1/internal/tenancy/businesses/${pjBiz.business_id}/document`,
      headers: { [TENANT_HEADER]: pjTenant },
    });
    expect(noAuth.statusCode).toBe(401);
  });
});
