import fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { ownerOf, startBusinessEnv, type BusinessEnv } from '../__tests__/business-env.ts';
import { createBusiness } from '../business/business.ts';
import { createBranch } from '../branches/branches.ts';
import { setOpeningHours } from '../hours/hours.ts';
import { tenancyPlugin } from '../plugin.ts';

let env: BusinessEnv;
beforeAll(async () => {
  env = await startBusinessEnv();
});
afterAll(async () => env?.stop());

const TOKEN = 'svc-token-tenancy-internal-test-0123456789';

describe('rotas internas do tenancy para spec 007', () => {
  it('devolve horário da filial e resumo de negócios/filiais por X-Tenant-Id e credencial', async () => {
    const tenantId = await env.provision();
    await env.spaces
      .tenant(tenantId)
      .insertInto('tenancy_client_profile')
      .values({
        tenant_id: uuidToBin(tenantId),
        person_type: null,
        document: null,
        document_hmac: null,
        legal_name: null,
        trade_name: null,
        fiscal_address: null,
        onboarding_path: 'network',
        acquisition_ref: null,
      })
      .execute();

    const owner = ownerOf(tenantId);
    const bdeps = { platform: env.spaces.platform, tenant: env.spaces.tenant(tenantId) };
    const biz = await createBusiness(bdeps, owner, { name: 'Clínica Interna', verticalCode: 'nails' });
    const branch = await createBranch(
      { ...bdeps, crypto: env.crypto, geocoder: env.geocoder },
      owner,
      { businessId: biz.business_id, name: 'Unidade Centro', address: { cep: '01310100', number: '100', geo_point: { lat: -23.56, lng: -46.65 } } },
    );
    await setOpeningHours(
      { tenant: bdeps.tenant },
      owner,
      branch.branch_id,
      {
        timezone: 'America/Sao_Paulo',
        weekly: [
          { weekday: 1, intervals: [{ start: '09:00', end: '18:00' }] },
          { weekday: 2, intervals: [{ start: '09:00', end: '18:00' }] },
          { weekday: 3, intervals: [] },
          { weekday: 4, intervals: [] },
          { weekday: 5, intervals: [] },
          { weekday: 6, intervals: [] },
          { weekday: 7, intervals: [] },
        ],
        exceptions: [{ date: '2026-12-25', kind: 'closed', intervals: [], source: 'manual' }],
      },
    );

    const app = fastify();
    await app.register(tenancyPlugin, {
      db: env.spaces.platform,
      serviceToken: TOKEN,
      gatewayToken: 'gw-test-token',
      allowFaultInjection: false,
      environment: 'test',
      gauges: false,
      business: { spaces: env.spaces, crypto: async () => env.crypto, geocoder: env.geocoder },
      releaseOn: () => true,
    });

    const unauth = await app.inject({ method: 'GET', url: `/v1/internal/tenancy/branches/${branch.branch_id}/hours`, headers: { [TENANT_HEADER]: tenantId } });
    expect(unauth.statusCode).toBe(401);

    const hoursRes = await app.inject({
      method: 'GET',
      url: `/v1/internal/tenancy/branches/${branch.branch_id}/hours`,
      headers: { authorization: `Bearer ${TOKEN}`, [TENANT_HEADER]: tenantId },
    });
    expect(hoursRes.statusCode).toBe(200);
    expect(hoursRes.json()).toMatchObject({
      timezone: 'America/Sao_Paulo',
      weekly: expect.arrayContaining([expect.objectContaining({ weekday: 1, intervals: [{ start: '09:00', end: '18:00' }] })]),
      exceptions: [{ date: '2026-12-25', kind: 'closed' }],
    });

    const summaryRes = await app.inject({
      method: 'GET',
      url: '/v1/internal/tenancy/businesses/summary',
      headers: { authorization: `Bearer ${TOKEN}`, [TENANT_HEADER]: tenantId },
    });
    expect(summaryRes.statusCode).toBe(200);
    expect(summaryRes.json()).toEqual({
      items: [
        {
          business_id: biz.business_id,
          name: biz.name,
          slug: biz.slug,
          state: 'draft',
          vertical_code: 'nails',
          cluster: 'A',
          category: 'Manicure e pedicure',
          health_restrictions: false,
          price_display: 'public',
          branches: [{ branch_id: branch.branch_id, name: 'Unidade Centro', slug: null, timezone: 'America/Sao_Paulo', state: 'draft' }],
        },
      ],
    });

    const missing = await app.inject({
      method: 'GET',
      url: `/v1/internal/tenancy/branches/${newId()}/hours`,
      headers: { authorization: `Bearer ${TOKEN}`, [TENANT_HEADER]: tenantId },
    });
    expect(missing.statusCode).toBe(404);

    await app.close();
  });
});
