import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ExtendHoldResponse, ConfirmOccupancyResponse, ReleaseOccupancyResponse } from '@koovela/sdk/zod/scheduling';
import { GW_TOKEN, startSchedulingEnv, SVC_TOKEN, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { expireOverdueHolds } from './expire-holds.ts';
import { schedulingPlugin } from '../plugin.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

describe('US3 + US2 contratos HTTP internos: holds, extensão, limite, expiração, confirmação sem brecha e tenant suspenso (T020/T028/T029/T030)', () => {
  it('cobre ciclo completo do hold, corrida na confirmação após vencimento e bloqueio de tenant suspenso', async () => {
    const tenantId = await env.provision();
    const businessId = newId();
    const branchId = newId();
    const serviceId = newId();
    const proId = newId();
    const consumerId = newId();

    env.state.businesses.push({
      business_id: businessId,
      state: 'published',
      vertical_code: 'nails',
      cluster: 'A',
      category: 'Manicure',
      health_restrictions: false,
      price_display: 'public',
      branches: [{ branch_id: branchId, name: 'Matriz', timezone: 'America/Sao_Paulo', state: 'active' }],
    });
    env.state.services.set(serviceId, {
      service_id: serviceId,
      service_version_id: newId(),
      duration_min: 30,
      prep_min: 0,
      cleanup_min: 0,
    });
    env.state.eligibleByBranchItem.set(`${branchId}:service:${serviceId}`, [
      { professional_id: proId, person_id: null, display_name: 'Pro Hold', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
    ]);
    env.state.workIntervalsByProBranch.set(`${proId}:${branchId}`, {
      version: 'v1',
      intervals: [{ start: '2026-08-10T12:00:00.000Z', end: '2026-08-10T20:00:00.000Z' }],
    });

    let currentTime = new Date('2026-08-10T11:00:00.000Z');
    const app = Fastify({ genReqId: () => newId() });
    await app.register(schedulingPlugin, {
      db: env.spaces.platform,
      spaces: env.spaces,
      ports: env.ports,
      redis: async () => env.redis,
      gatewayToken: GW_TOKEN,
      serviceToken: SVC_TOKEN,
      releaseOn: () => true,
      now: () => currentTime,
    });

    const hdrs = () => ({ authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId, 'idempotency-key': newId() });

    // 1. Cria hold #1 -> expiração em 10 min
    const h1 = await app.inject({
      method: 'POST',
      url: '/v1/internal/scheduling/occupancies/holds',
      headers: hdrs(),
      payload: {
        branch_id: branchId,
        item_kind: 'service',
        item_id: serviceId,
        professional_id: proId,
        start: '2026-08-10T13:00:00.000Z',
        origin: 'consumer_app',
        consumer_id: consumerId,
      },
    });
    expect(h1.statusCode).toBe(201);
    const hold1 = h1.json();
    expect(hold1.expires_at).toBe('2026-08-10T11:10:00.000Z');

    // Estende 1x -> 30 min a partir da criação
    const ext1 = await app.inject({
      method: 'POST',
      url: `/v1/internal/scheduling/occupancies/${hold1.occupancy_id}/extend`,
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId },
    });
    expect(ext1.statusCode).toBe(200);
    expect(ExtendHoldResponse.parse(ext1.json()).expires_at).toBe('2026-08-10T11:30:00.000Z');

    // 2ª extensão recusada (409)
    const ext2 = await app.inject({
      method: 'POST',
      url: `/v1/internal/scheduling/occupancies/${hold1.occupancy_id}/extend`,
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId },
    });
    expect(ext2.statusCode).toBe(409);

    // Hold #2 ativo -> ok; Hold #3 -> 409 hold_limit_reached (REQ-AGD-033)
    const h2 = await app.inject({
      method: 'POST',
      url: '/v1/internal/scheduling/occupancies/holds',
      headers: hdrs(),
      payload: {
        branch_id: branchId,
        item_kind: 'service',
        item_id: serviceId,
        professional_id: proId,
        start: '2026-08-10T14:00:00.000Z',
        origin: 'consumer_web',
        consumer_id: consumerId,
      },
    });
    expect(h2.statusCode).toBe(201);

    const h3 = await app.inject({
      method: 'POST',
      url: '/v1/internal/scheduling/occupancies/holds',
      headers: hdrs(),
      payload: {
        branch_id: branchId,
        item_kind: 'service',
        item_id: serviceId,
        professional_id: proId,
        start: '2026-08-10T15:00:00.000Z',
        origin: 'consumer_app',
        consumer_id: consumerId,
      },
    });
    expect(h3.statusCode).toBe(409);
    expect(h3.json().code).toBe('scheduling.hold_limit_reached');

    // Confirma hold #1 -> vira definitive na mesma linha + libera vaga de contador (permite criar novo hold #3)
    const conf = await app.inject({
      method: 'POST',
      url: `/v1/internal/scheduling/occupancies/${hold1.occupancy_id}/confirm`,
      headers: hdrs(),
      payload: { appointment_id: newId() },
    });
    expect(conf.statusCode).toBe(200);
    expect(ConfirmOccupancyResponse.parse(conf.json()).kind).toBe('definitive');

    // Avança relógio em 15 minutos -> hold #2 vence e reaper libera com evento
    currentTime = new Date('2026-08-10T11:45:00.000Z');
    const reaped = await expireOverdueHolds({ tenant: env.spaces.tenant(tenantId), now: () => currentTime }, tenantId);
    expect(reaped).toBe(1);
    const outbox = await env.spaces.tenant(tenantId).selectFrom('scheduling_outbox').select('event_type').execute();
    expect(outbox.some((r) => r.event_type === 'scheduling.hold.expired.v1')).toBe(true);

    // T030: hold #2 expirou e outro pegou a mesma janela (14:00Z); confirmar hold #2 → 409 slot_taken com alternativas
    const taker = await app.inject({
      method: 'POST',
      url: '/v1/internal/scheduling/occupancies',
      headers: hdrs(),
      payload: {
        branch_id: branchId,
        item_kind: 'service',
        item_id: serviceId,
        professional_id: proId,
        start: '2026-08-10T14:00:00.000Z',
        origin: 'staff_panel',
        appointment_id: newId(),
      },
    });
    expect(taker.statusCode).toBe(201);

    const lateConfirm = await app.inject({
      method: 'POST',
      url: `/v1/internal/scheduling/occupancies/${h2.json().occupancy_id}/confirm`,
      headers: hdrs(),
      payload: { appointment_id: newId() },
    });
    expect(lateConfirm.statusCode).toBe(409);
    expect(lateConfirm.json().code).toBe('scheduling.slot_taken');
    expect(lateConfirm.json().alternatives.length).toBeGreaterThan(0);

    // Listagem e liberação via rota interna
    const listRes = await app.inject({
      method: 'GET',
      url: `/v1/internal/scheduling/occupancies?professional_id=${proId}&from=2026-08-10T00:00:00Z&to=2026-08-11T00:00:00Z`,
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().items).toHaveLength(2);

    const relRes = await app.inject({
      method: 'POST',
      url: `/v1/internal/scheduling/occupancies/${taker.json().occupancy_id}/release`,
      headers: hdrs(),
      payload: { reason: 'cancelled' },
    });
    expect(relRes.statusCode).toBe(200);
    expect(ReleaseOccupancyResponse.parse(relRes.json()).released_count).toBe(1);

    // Tenant suspenso não aceita novas ocupações (T020 edge case)
    env.state.tenantState = 'suspended';
    const suspendedRes = await app.inject({
      method: 'POST',
      url: '/v1/internal/scheduling/occupancies',
      headers: hdrs(),
      payload: {
        branch_id: branchId,
        item_kind: 'service',
        item_id: serviceId,
        professional_id: proId,
        start: '2026-08-10T16:00:00.000Z',
        origin: 'staff_panel',
        appointment_id: newId(),
      },
    });
    expect(suspendedRes.statusCode).toBe(409);
    expect(suspendedRes.json().code).toBe('scheduling.tenant_inactive');
    env.state.tenantState = 'active';

    await app.close();
  });
});
