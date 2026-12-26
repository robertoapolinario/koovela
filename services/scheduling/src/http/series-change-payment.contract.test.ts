import { SeriesCommandBody } from '@koovela/sdk/zod/series';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER } from '@koovela/platform-tenancy';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { problemHandler } from './problem.ts';
import { registerSeriesRoutes, type SeriesCommandInput } from './series.ts';

const GW = 'gw-secret';
const TENANT = '01900000-0000-7000-8000-000000000001';
const SERIES = '01900000-0000-7000-8000-000000000002';
const PACKAGE = '01900000-0000-7000-8000-000000000003';
const URL_CHANGE = `/v1/series/${SERIES}/change-payment`;

const staff = (role: string) => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  'x-tenant-id': TENANT,
  'idempotency-key': 'troca-1',
  [ACTOR_HEADER]: encodeActor({
    kind: 'staff',
    subject_id: '01900000-0000-7000-8000-000000000050',
    tenant_id: TENANT,
    auth_time: Math.floor(Date.now() / 1000),
    session_id: '01900000-0000-7000-8000-000000000051',
  }),
  [ROLES_HEADER]: role,
});

function build() {
  const calls: { tenantId: string; input: SeriesCommandInput }[] = [];
  const app = Fastify();
  problemHandler(app);
  registerSeriesRoutes(app, {
    spaces: {} as never,
    ports: {} as never,
    getRedis: async () => null,
    gatewayToken: () => GW,
    releaseSeriesOn: () => true,
    ops: {
      async command(tenantId: string, input: SeriesCommandInput) {
        calls.push({ tenantId, input });
        return { series_id: SERIES } as never;
      },
    } as never,
  });
  return { app, calls };
}

describe('troca da forma de pagamento da série (T043; REQ-SER-003/044)', () => {
  it.each([
    [{ payment_mode: 'package', package_account_id: PACKAGE }],
    [{ payment_mode: 'deposit_per_occurrence', authorize_auto_charge: true }],
    [{ payment_mode: 'on_site' }],
  ])('repassa a escolha %j, no formato do contrato', async (payload) => {
    const { app, calls } = build();
    expect(SeriesCommandBody.safeParse(payload).success).toBe(true);
    const res = await app.inject({ method: 'POST', url: URL_CHANGE, headers: staff('owner'), payload });
    expect(res.statusCode).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ tenantId: TENANT, input: { command: 'change-payment', seriesId: SERIES, payment: payload } });
  });

  it.each([[{}], [{ payment_mode: 'boleto' }], [{ payment_mode: 'package', package_account_id: 'x' }]])('recusa %j com 400', async (payload) => {
    const { app, calls } = build();
    const res = await app.inject({ method: 'POST', url: URL_CHANGE, headers: staff('owner'), payload });
    expect(res.statusCode).toBe(400);
    expect(calls).toHaveLength(0);
  });
});
