import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { GW_TOKEN, ownerHeaders, startSchedulingEnv, SVC_TOKEN, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { testNoteCrypto } from '../crypto.ts';
import { schedulingPlugin } from '../plugin.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: false });
}, 300_000);

afterAll(async () => env?.stop());

function consHeaders(consumerId: string, tenantId?: string) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
    [ACTOR_HEADER]: encodeActor({
      kind: 'consumer',
      subject_id: consumerId,
      session_id: newId(),
      auth_time: Math.floor(Date.now() / 1000),
    }),
    ...(tenantId ? { [TENANT_HEADER]: tenantId } : {}),
    [ROLES_HEADER]: 'consumer',
  };
}

describe('Concorrência do ciclo de vida (Spec 009; CONST I & V)', () => {
  it('duas remarcações simultâneas para o mesmo horário resultam em exatamente 1 sucesso e zero reserva dupla', async () => {
    const tenantId = await env.provision();
    const businessId = newId();
    const branchId = newId();
    const serviceId = newId();
    const pro1 = newId();
    const c1 = newId();
    const c2 = newId();

    env.state.businessesByTenant.set(tenantId, [
      {
        business_id: businessId,
        name: 'Clinica',
        slug: 'clinica-conc',
        state: 'published',
        vertical_code: 'beauty',
        cluster: 'beauty',
        category: 'spa',
        health_restrictions: false,
        price_display: 'public',
        branches: [{ branch_id: branchId, name: 'Matriz', timezone: 'America/Sao_Paulo', state: 'active' }],
      },
    ]);
    env.state.branchHours.set(branchId, {
      timezone: 'America/Sao_Paulo',
      version: 1,
      weekly: [{ weekday: 1, intervals: [{ start: '08:00', end: '20:00' }] }],
      exceptions: [],
    });
    env.state.services.set(serviceId, {
      service_id: serviceId,
      service_version_id: newId(),
      branch_price_version_id: newId(),
      name: 'Massagem',
      duration_min: 30,
      prep_min: 0,
      cleanup_min: 0,
      price_kind: 'fixed',
      price: { amount_cents: 6000n, currency: 'BRL' },
      visibility: 'public',
    });
    env.state.eligibleByBranchItem.set(`${branchId}:service:${serviceId}`, [
      { professional_id: pro1, person_id: null, display_name: 'Pro A', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
    ]);
    env.state.workIntervalsByProBranch.set(`${pro1}:${branchId}`, {
      version: 'v1',
      intervals: [{ start: '2026-08-10T11:00:00.000Z', end: '2026-08-10T20:00:00.000Z' }],
    });

    const app = Fastify({ genReqId: () => newId() });
    await app.register(schedulingPlugin, {
      db: env.spaces.platform,
      spaces: env.spaces,
      ports: env.ports,
      redis: async () => null,
      crypto: testNoteCrypto(),
      gatewayToken: GW_TOKEN,
      serviceToken: SVC_TOKEN,
      releaseOn: () => true,
      releaseAppointmentsOn: () => true,
      now: () => new Date('2026-08-10T10:00:00.000Z'),
    });

    const a1 = (
      await app.inject({
        method: 'POST',
        url: '/v1/tenant/appointments',
        headers: { ...ownerHeaders(tenantId), 'idempotency-key': newId() },
        payload: {
          branch_id: branchId,
          item_kind: 'service',
          item_id: serviceId,
          professional_id: pro1,
          start: '2026-08-10T12:00:00.000Z',
          consumer_id: c1,
        },
      })
    ).json();

    const a2 = (
      await app.inject({
        method: 'POST',
        url: '/v1/tenant/appointments',
        headers: { ...ownerHeaders(tenantId), 'idempotency-key': newId() },
        payload: {
          branch_id: branchId,
          item_kind: 'service',
          item_id: serviceId,
          professional_id: pro1,
          start: '2026-08-10T13:00:00.000Z',
          consumer_id: c2,
        },
      })
    ).json();

    const contestedSlot = '2026-08-10T15:00:00.000Z';
    const [r1, r2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/v1/consumer/appointments/${a1.appointment_id}/reschedule`,
        headers: { ...consHeaders(c1), 'idempotency-key': newId() },
        payload: { start: contestedSlot },
      }),
      app.inject({
        method: 'POST',
        url: `/v1/consumer/appointments/${a2.appointment_id}/reschedule`,
        headers: { ...consHeaders(c2), 'idempotency-key': newId() },
        payload: { start: contestedSlot },
      }),
    ]);

    const codes = [r1.statusCode, r2.statusCode].sort((x, y) => x - y);
    expect(codes).toEqual([200, 409]);

    const activeAtTarget = await env.spaces
      .tenant(tenantId)
      .selectFrom('scheduling_appointment')
      .select('appointment_id')
      .where('state', '=', 'CONFIRMADO')
      .where('start_at', '=', new Date(contestedSlot))
      .execute();
    expect(activeAtTarget).toHaveLength(1);

    await app.close();
  }, 45_000);
});
