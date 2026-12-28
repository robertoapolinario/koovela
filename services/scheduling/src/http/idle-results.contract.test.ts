import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { IdleResultsResponse } from '@koovela/sdk/zod/waitlist';
import { withFlag } from '@koovela/testing/with-flag';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { IdleResults } from '../idle/results.ts';
import { registerIdleRoutes } from './idle.ts';
import { problemHandler } from './problem.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

/** T037 (spec 014, US6; REQ-FIL-052): resultados do horário ocioso por período. */
const GW = 'gw-secret';
const [TENANT, STAFF, BUSINESS] = ['01900000-0000-7000-8000-000000000001', '01900000-0000-7000-8000-000000000010', '01900000-0000-7000-8000-000000000030'] as const;
const headers = (role = 'owner') => ({
  [GATEWAY_TOKEN_HEADER]: GW,
  [TENANT_HEADER]: TENANT,
  [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: STAFF, auth_time: 1, session_id: STAFF, tenant_id: TENANT }),
  [ROLES_HEADER]: role,
});

function build(on = true, fee: bigint | null = 1240n) {
  const asked: unknown[] = [];
  const app = Fastify();
  problemHandler(app);
  registerIdleRoutes(app, {
    spaces: {} as never,
    ports: {} as never,
    gatewayToken: () => GW,
    releaseIdleOn: () => on,
    ops: {
      results: async (tenantId, businessId, period): Promise<IdleResults> => {
        asked.push({ tenantId, businessId, period });
        return { ...period, sent: 124, accepted: 31, completed: 27, revenue_cents: 341_000n, discount_cents: 68_200n, fee_cents: fee };
      },
    },
  });
  const get = (query: string, h: Record<string, string> = headers()) => app.inject({ url: `/v1/tenant/idle-rule/results?${query}`, headers: h });
  return { get, asked };
}
const DECEMBER = `business_id=${BUSINESS}&from=2026-12-01&to=2026-12-31`;

describe('idleResults', () => {
  it('devolve o contrato, em centavos, para o Proprietário', async () => {
    const { get, asked } = build();
    const r = await get(DECEMBER);
    expect(r.statusCode).toBe(200);
    expect(IdleResultsResponse.parse(r.json())).toEqual({ from: '2026-12-01', to: '2026-12-31', sent: 124, accepted: 31, completed: 27, revenue_cents: 341_000, discount_cents: 68_200, fee_cents: 1240 });
    expect(asked).toEqual([{ tenantId: TENANT, businessId: BUSINESS, period: { from: '2026-12-01', to: '2026-12-31' } }]);
    expect(IdleResultsResponse.parse((await build(true, null).get(DECEMBER)).json()).fee_cents).toBeNull();
  });

  it('401 sem credencial, 403 para os outros papéis, 400 com período inválido', async () => {
    const { get, asked } = build();
    expect((await get(DECEMBER, {})).statusCode).toBe(401);
    for (const role of ['manager', 'receptionist', 'professional']) expect((await get(DECEMBER, headers(role))).statusCode).toBe(403);
    const period = (from: string, to: string) => `business_id=${BUSINESS}&from=${from}&to=${to}`;
    for (const wrong of ['from=2026-12-01&to=2026-12-31', period('2026-12-31', '2026-12-01'), period('2025-12-01', '2026-12-31'), period('01/12/2026', '2026-12-31')]) {
      expect((await get(wrong)).statusCode, wrong).toBe(400);
    }
    expect((await get(period('2026-01-01', '2026-12-31'))).statusCode).toBe(200);
    expect(asked).toHaveLength(1);
  });

  withFlag('scheduling.idle', [true, false], (on) => {
    it('responde só com a função ligada', async () => {
      expect((await build(on).get(DECEMBER)).statusCode).toBe(on ? 200 : 404);
    });
  });
});
