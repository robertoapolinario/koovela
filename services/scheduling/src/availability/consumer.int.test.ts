import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { GetConsumerAvailabilityResponse, GetSchedulingSettingsResponse } from '@koovela/sdk/zod/scheduling';
import { GW_TOKEN, ownerHeaders, startSchedulingEnv, SVC_TOKEN, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { createOccupancy } from '../occupancy/write.ts';
import { schedulingPlugin } from '../plugin.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv();
});
afterAll(async () => env?.stop());

describe('US1: disponibilidade do consumidor, configurações e T060 (subject_id)', () => {
  it('respeita antecedência, horizonte, escolha desligada, próximo dia livre, estado suspenso e subject_id (REQ-AGD-001..009)', async () => {
    const tenantId = await env.provision();
    const businessId = newId();
    const branchId = newId();
    const serviceId = newId();
    const svId = newId();
    const pro1 = newId();
    const pro2 = newId();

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
      service_version_id: svId,
      duration_min: 30,
      prep_min: 5,
      cleanup_min: 5,
    });
    env.state.eligibleByBranchItem.set(`${branchId}:service:${serviceId}`, [
      { professional_id: pro1, person_id: null, display_name: 'Pro 1', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
      { professional_id: pro2, person_id: null, display_name: 'Pro 2', duration_min: 45, valid_from: '2026-01-01T00:00:00Z' },
    ]);
    // Trabalham segunda (2026-08-10) das 09:00..12:00 BRT (12:00Z..15:00Z) e quarta (2026-08-12) 09:00..12:00 BRT
    env.state.workIntervalsByProBranch.set(`${pro1}:${branchId}`, {
      version: 'v1',
      intervals: [
        { start: '2026-08-10T12:00:00.000Z', end: '2026-08-10T15:00:00.000Z' },
        { start: '2026-08-12T12:00:00.000Z', end: '2026-08-12T15:00:00.000Z' },
      ],
    });
    env.state.workIntervalsByProBranch.set(`${pro2}:${branchId}`, {
      version: 'v1',
      intervals: [
        { start: '2026-08-10T12:00:00.000Z', end: '2026-08-10T15:00:00.000Z' },
        { start: '2026-08-12T12:00:00.000Z', end: '2026-08-12T15:00:00.000Z' },
      ],
    });

    // Agora fixo: 2026-08-10 08:30 BRT (11:30Z). Com antecedência padrão 120 min (2h), 1º início é >= 10:30 BRT (13:30Z).
    const now = () => new Date('2026-08-10T11:30:00.000Z');
    const app = Fastify({ genReqId: () => newId() });
    await app.register(schedulingPlugin, {
      db: env.spaces.platform,
      spaces: env.spaces,
      ports: env.ports,
      redis: async () => env.redis,
      gatewayToken: GW_TOKEN,
      serviceToken: SVC_TOKEN,
      releaseOn: () => true,
      now,
    });

    // Settings: somente Proprietário edita (gerente recebe 403)
    const mgrPut = await app.inject({
      method: 'PUT',
      url: '/v1/tenant/scheduling/settings',
      headers: ownerHeaders(tenantId, { roles: ['manager'], branchScope: [branchId] }),
      payload: { business_id: businessId, slot_grid_min: 30 },
    });
    expect(mgrPut.statusCode).toBe(403);

    // Ocupa pro1 das 10:30 às 11:00 BRT em definitivo (pro1 fica com 1 ocupação, pro2 com 0)
    await createOccupancy(
      { tenant: env.spaces.tenant(tenantId), ports: env.ports, getRedis: async () => env.redis, now },
      {
        tenantId,
        branch_id: branchId,
        item_kind: 'service',
        item_id: serviceId,
        professional_id: pro1,
        start: '2026-08-10T13:30:00.000Z',
        origin: 'staff_panel',
        kind: 'definitive',
        appointment_id: newId(),
        correlationId: newId(),
      },
    );

    // Consulta pública /v1/public/:slug/availability (contrato T012)
    const res = await app.inject({
      method: 'GET',
      url: `/v1/public/salao-teste/availability?branch_id=${branchId}&item_kind=service&item_id=${serviceId}&from=2026-08-10&days=1`,
      headers: { 'x-koovela-gateway-token': GW_TOKEN, 'x-tenant-id': tenantId },
    });
    expect(res.statusCode).toBe(200);
    const parsed = GetConsumerAvailabilityResponse.parse(res.json());
    expect(parsed.timezone).toBe('America/Sao_Paulo');
    expect(parsed.grid_min).toBe(15);
    const dayStarts = parsed.days[0]!.starts;
    // Nenhum início antes de 10:30 BRT (13:30Z)
    expect(dayStarts.every((s) => s.start >= '2026-08-10T13:30:00.000Z')).toBe(true);
    // Às 10:30 BRT (13:30Z), apenas pro2 aparece livre porque pro1 está ocupado
    const slot1030 = dayStarts.find((s) => s.start === '2026-08-10T13:30:00.000Z');
    expect(slot1030?.professional_ids).toEqual([pro2]);

    // "Qualquer profissional" atribui pro2 (menos ocupado: 0 contra 1 de pro1)
    const holdAny = await app.inject({
      method: 'POST',
      url: '/v1/internal/scheduling/occupancies/holds',
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId, 'idempotency-key': newId() },
      payload: {
        branch_id: branchId,
        item_kind: 'service',
        item_id: serviceId,
        professional_id: null,
        start: '2026-08-10T13:30:00.000Z',
        origin: 'consumer_web',
      },
    });
    expect(holdAny.statusCode).toBe(201);
    expect(holdAny.json().professional_id).toBe(pro2);

    // Se buscar terça 2026-08-11 (sem expediente), next_available_date devolve quarta 2026-08-12 (REQ-AGD-008)
    const tueRes = await app.inject({
      method: 'GET',
      url: `/v1/public/salao-teste/availability?branch_id=${branchId}&item_kind=service&item_id=${serviceId}&from=2026-08-11&days=1`,
      headers: { 'x-koovela-gateway-token': GW_TOKEN, 'x-tenant-id': tenantId },
    });
    expect(tueRes.statusCode).toBe(200);
    expect(tueRes.json().days[0].starts).toEqual([]);
    expect(tueRes.json().next_available_date).toBe('2026-08-12');

    // Dono desliga consumer_picks_professional (REQ-AGD-005)
    const settingsPut = await app.inject({
      method: 'PUT',
      url: '/v1/tenant/scheduling/settings',
      headers: ownerHeaders(tenantId),
      payload: { business_id: businessId, consumer_picks_professional: false, horizon_days: 30 },
    });
    expect(settingsPut.statusCode).toBe(200);
    expect(GetSchedulingSettingsResponse.parse(settingsPut.json()).consumer_picks_professional).toBe(false);

    // T060: adaptador de duração por subject_id (pet porte G → 120 min + versão) restringe horários que só cabem 30 min
    const subjApp = Fastify({ genReqId: () => newId() });
    await subjApp.register(schedulingPlugin, {
      db: env.spaces.platform,
      spaces: env.spaces,
      ports: {
        ...env.ports,
        subjectDuration: {
          async resolveDuration() {
            return { durationMin: 120, durationRuleVersionId: '0190f0a1-0000-7000-8000-000000000099' };
          },
        },
      },
      redis: async () => env.redis,
      gatewayToken: GW_TOKEN,
      serviceToken: SVC_TOKEN,
      releaseOn: () => true,
      now,
    });
    const petRes = await subjApp.inject({
      method: 'GET',
      url: `/v1/public/salao-teste/availability?branch_id=${branchId}&item_kind=service&item_id=${serviceId}&subject_id=${newId()}&from=2026-08-12&days=1`,
      headers: { 'x-koovela-gateway-token': GW_TOKEN, 'x-tenant-id': tenantId },
    });
    expect(petRes.statusCode).toBe(200);
    expect(petRes.json().duration_rule_version_id).toBe('0190f0a1-0000-7000-8000-000000000099');
    // Janela 09:00..12:00 BRT tem 180 min; com 5m prep + 120m + 5m cleanup = 130m, último início <= 09:50 (09:45 BRT = 12:45Z)
    expect(petRes.json().days[0].starts.every((s: { start: string }) => s.start <= '2026-08-12T12:45:00.000Z')).toBe(true);
    await subjApp.close();

    // Filial pausada → endpoint público retorna lista vazia (REQ-AGD-009)
    env.state.businesses[0] = {
      ...env.state.businesses[0]!,
      branches: [{ branch_id: branchId, name: 'Matriz', timezone: 'America/Sao_Paulo', state: 'paused' }],
    };
    const pausedRes = await app.inject({
      method: 'GET',
      url: `/v1/public/salao-teste/availability?branch_id=${branchId}&item_kind=service&item_id=${serviceId}&from=2026-08-12&days=1`,
      headers: { 'x-koovela-gateway-token': GW_TOKEN, 'x-tenant-id': tenantId },
    });
    expect(pausedRes.statusCode).toBe(200);
    expect(pausedRes.json().days[0].starts).toEqual([]);

    await app.close();
  });
});
