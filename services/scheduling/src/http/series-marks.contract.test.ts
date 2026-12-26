import { ListMySeriesMarksResponse } from '@koovela/sdk/zod/series';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER } from '@koovela/platform-tenancy';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { problemHandler } from './problem.ts';
import { registerSeriesRoutes } from './series.ts';

const GW = 'gw-secret';
const TENANT = '01900000-0000-7000-8000-000000000001';
const PRO = '01900000-0000-7000-8000-000000000050';
const MARK = { appointment_id: '01900000-0000-7000-8000-000000000091', series_id: '01900000-0000-7000-8000-000000000002', sequence: 3, occurrence_count: 10 };

function get(role: string, on = true) {
  const app = Fastify();
  problemHandler(app);
  registerSeriesRoutes(app, {
    spaces: {} as never,
    ports: {} as never,
    getRedis: async () => null,
    gatewayToken: () => GW,
    releaseSeriesOn: () => on,
    listMarks: async (c) => (c.accountId === PRO && c.tenantId === TENANT ? [MARK] : []),
  });
  return app.inject({
    method: 'GET',
    url: '/v1/pro/series-marks',
    headers: {
      [GATEWAY_TOKEN_HEADER]: GW,
      'x-tenant-id': TENANT,
      [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: PRO, tenant_id: TENANT, auth_time: 0, session_id: '01900000-0000-7000-8000-000000000051' }),
      [ROLES_HEADER]: role,
    },
  });
}

describe('GET /v1/pro/series-marks (T048; REQ-SER-051)', () => {
  it('o profissional recebe as próprias vezes, no formato do contrato', async () => {
    const res = await get('professional');
    expect(res.statusCode).toBe(200);
    expect(ListMySeriesMarksResponse.parse(res.json())).toEqual({ items: [MARK] });
  });

  it('com a flag desligada responde 404, e papel de fora 403', async () => {
    expect((await get('professional', false)).statusCode).toBe(404);
    expect((await get('accountant')).statusCode).toBe(403);
  });
});
