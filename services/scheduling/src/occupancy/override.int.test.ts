import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readAuditOutbox } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { GW_TOKEN, ownerHeaders, startSchedulingEnv, SVC_TOKEN, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { schedulingPlugin } from '../plugin.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

describe('US5 visão de equipe e encaixe controlado (T037/T038; REQ-AGD-040..043)', () => {
  it('permite equipe ver horários sem antecedência e com filial pausada, audita override fora da escala e bloqueia folga/sobreposição', async () => {
    const tenantId = await env.provision();
    const businessId = newId();
    const branchId = newId();
    const serviceId = newId();
    const proId = newId();

    env.state.businesses.push({
      business_id: businessId,
      state: 'unpublished',
      vertical_code: 'nails',
      cluster: 'A',
      category: 'Manicure',
      health_restrictions: false,
      price_display: 'public',
      branches: [{ branch_id: branchId, name: 'Matriz', timezone: 'America/Sao_Paulo', state: 'paused' }],
    });
    env.state.services.set(serviceId, {
      service_id: serviceId,
      service_version_id: newId(),
      duration_min: 30,
      prep_min: 0,
      cleanup_min: 0,
      visibility: 'internal',
    });
    env.state.eligibleByBranchItem.set(`${branchId}:service:${serviceId}`, [
      { professional_id: proId, person_id: null, display_name: 'Pro Staff', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
    ]);
    // Escala das 09:00..12:00 BRT (12:00Z..15:00Z)
    env.state.workIntervalsByProBranch.set(`${proId}:${branchId}`, {
      version: 'v1',
      intervals: [{ start: '2026-08-10T12:00:00.000Z', end: '2026-08-10T15:00:00.000Z' }],
    });
    // Folga aprovada das 13:00..14:00 BRT (16:00Z..17:00Z)
    env.state.timeOffByPro.set(proId, [
      { time_off_id: newId(), starts_at: '2026-08-10T16:00:00.000Z', ends_at: '2026-08-10T17:00:00.000Z', kind: 'absence', state: 'approved' },
    ]);

    const now = () => new Date('2026-08-10T11:50:00.000Z');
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

    // T037: GET /v1/tenant/availability vê horários imediatos (sem antecedência), serviço interno e aviso business_paused
    const staffAvail = await app.inject({
      method: 'GET',
      url: `/v1/tenant/availability?branch_id=${branchId}&item_kind=service&item_id=${serviceId}&from=2026-08-10&days=1&include_outside_hours=true`,
      headers: ownerHeaders(tenantId, { roles: ['receptionist'], branchScope: [branchId] }),
    });
    expect(staffAvail.statusCode).toBe(200);
    expect(staffAvail.json().business_paused).toBe(true);
    const starts = staffAvail.json().days[0].starts as { start: string; outside_hours?: boolean }[];
    // 12:00Z (09:00 BRT) aparece mesmo estando a apenas 10 min de `now`
    expect(starts.some((s) => s.start === '2026-08-10T12:00:00.000Z' && !s.outside_hours)).toBe(true);
    // Fora da escala (ex. 15:00Z) aparece marcado `outside_hours=true`, mas 16:00Z (folga aprovada) NÃO aparece
    expect(starts.some((s) => s.start === '2026-08-10T15:00:00.000Z' && s.outside_hours === true)).toBe(true);
    expect(starts.some((s) => s.start === '2026-08-10T16:00:00.000Z')).toBe(false);

    // Sem override, fora da escala (18:00Z) recusa com 409 outside_work_hours
    const noOverride = await app.inject({
      method: 'POST',
      url: '/v1/internal/scheduling/occupancies',
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId, 'idempotency-key': newId() },
      payload: {
        branch_id: branchId,
        item_kind: 'service',
        item_id: serviceId,
        professional_id: proId,
        start: '2026-08-10T18:00:00.000Z',
        origin: 'staff_panel',
        appointment_id: newId(),
      },
    });
    expect(noOverride.statusCode).toBe(409);
    expect(noOverride.json().code).toBe('scheduling.outside_work_hours');

    // Com override + motivo, fora da escala é aceito e registrado em auditoria (`scheduling.override`)
    const operatorId = newId();
    const withOverride = await app.inject({
      method: 'POST',
      url: '/v1/internal/scheduling/occupancies',
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId, 'idempotency-key': newId(), 'x-koovela-operator': operatorId },
      payload: {
        branch_id: branchId,
        item_kind: 'service',
        item_id: serviceId,
        professional_id: proId,
        start: '2026-08-10T18:00:00.000Z',
        origin: 'staff_panel',
        appointment_id: newId(),
        override: { reason: 'Cliente VIP encaixe autorizado' },
      },
    });
    expect(withOverride.statusCode).toBe(201);
    expect(withOverride.json().override_reason).toBe('Cliente VIP encaixe autorizado');
    const audits = await readAuditOutbox(env.spaces.tenant(tenantId), 'scheduling');
    expect(audits.some((a) => a.action === 'scheduling.override' && a.justification === 'Cliente VIP encaixe autorizado')).toBe(true);

    // Folga aprovada NUNCA permite encaixe (mesmo com override → 409 time_off_conflict)
    const onTimeOff = await app.inject({
      method: 'POST',
      url: '/v1/internal/scheduling/occupancies',
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId, 'idempotency-key': newId() },
      payload: {
        branch_id: branchId,
        item_kind: 'service',
        item_id: serviceId,
        professional_id: proId,
        start: '2026-08-10T16:00:00.000Z',
        origin: 'staff_panel',
        appointment_id: newId(),
        override: { reason: 'Tentativa indevida em folga' },
      },
    });
    expect(onTimeOff.statusCode).toBe(409);
    expect(onTimeOff.json().code).toBe('scheduling.time_off_conflict');

    // Sobreposição a ocupação existente NUNCA é permitida (nem com override → 409 slot_taken)
    const overlap = await app.inject({
      method: 'POST',
      url: '/v1/internal/scheduling/occupancies',
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId, 'idempotency-key': newId() },
      payload: {
        branch_id: branchId,
        item_kind: 'service',
        item_id: serviceId,
        professional_id: proId,
        start: '2026-08-10T18:15:00.000Z',
        origin: 'staff_panel',
        appointment_id: newId(),
        override: { reason: 'Tentativa sobreposta' },
      },
    });
    expect(overlap.statusCode).toBe(409);
    expect(overlap.json().code).toBe('scheduling.slot_taken');

    await app.close();
  });
});
