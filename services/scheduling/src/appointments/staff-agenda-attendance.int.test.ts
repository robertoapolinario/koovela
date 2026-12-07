import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import {
  AppointmentsInWindowResponse,
  CheckInAppointmentResponse,
  CheckOutAppointmentResponse,
  CorrectAppointmentNoShowResponse,
  CreateManualAppointmentResponse,
  GetAgendaResponse,
  GetAppointmentHistoryResponse,
  GetMyAgendaResponse,
  GetTenantAppointmentResponse,
  ListAffectedResponse,
  ListPendingRecordsResponse,
  MarkAppointmentNoShowResponse,
  ResolveAffectedAppointmentsResponse,
  SearchTenantClientsResponse,
} from '@koovela/sdk/zod/appointments';
import { GW_TOKEN, ownerHeaders, startSchedulingEnv, SVC_TOKEN, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { affectedWorkforceConsumer } from '../agenda/affected.ts';
import { sweepPendingRecordsForTenant } from '../agenda/pending-records.ts';
import { testNoteCrypto } from '../crypto.ts';
import { schedulingPlugin } from '../plugin.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
}, 300_000);

afterAll(async () => {
  await env?.stop();
});

describe('US4/US5/US6/US7: manual, agenda, afetados, check-in/out, no-show e /pro/agenda', () => {
  it('cobre pré-cadastro, encaixe, troca de profissional, sigilo de nota, afetados, no-show/48h e offline', async () => {
    const tenantId = await env.provision();
    const businessId = newId();
    const branchId = newId();
    const otherBranchId = newId();
    const serviceId = newId();
    const fromServiceId = newId();
    const pro1 = newId();
    const pro2 = newId();

    env.state.businessesByTenant.set(tenantId, [
      {
        business_id: businessId,
        name: 'Barbearia Central',
        slug: 'barbearia-central',
        state: 'published',
        vertical_code: 'beauty',
        cluster: 'beauty',
        category: 'barber',
        health_restrictions: false,
        price_display: 'public',
        branches: [
          { branch_id: branchId, name: 'Centro', timezone: 'America/Sao_Paulo', state: 'active' },
          { branch_id: otherBranchId, name: 'Sul', timezone: 'America/Sao_Paulo', state: 'active' },
        ],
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
      name: 'Barba',
      duration_min: 30,
      prep_min: 0,
      cleanup_min: 0,
      price_kind: 'fixed',
      price: { amount_cents: 4500n, currency: 'BRL' },
      visibility: 'public',
    });
    env.state.services.set(fromServiceId, {
      service_id: fromServiceId,
      service_version_id: newId(),
      branch_price_version_id: newId(),
      name: 'Coloração',
      duration_min: 60,
      prep_min: 0,
      cleanup_min: 0,
      price_kind: 'from',
      price: { amount_cents: 12000n, currency: 'BRL' },
      visibility: 'internal',
    });
    env.state.eligibleByBranchItem.set(`${branchId}:service:${serviceId}`, [
      { professional_id: pro1, person_id: null, display_name: 'Carlos', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
      { professional_id: pro2, person_id: null, display_name: 'Diego', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
    ]);
    env.state.eligibleByBranchItem.set(`${branchId}:service:${fromServiceId}`, [
      { professional_id: pro1, person_id: null, display_name: 'Carlos', duration_min: null, valid_from: '2026-01-01T00:00:00Z' },
    ]);
    for (const p of [pro1, pro2]) {
      env.state.workIntervalsByProBranch.set(`${p}:${branchId}`, {
        version: 'v1',
        intervals: [{ start: '2026-08-10T11:00:00.000Z', end: '2026-08-10T20:00:00.000Z' }],
      });
    }

    let currentNow = new Date('2026-08-10T10:00:00.000Z');
    const app: FastifyInstance = Fastify({ genReqId: () => newId() });
    await app.register(schedulingPlugin, {
      db: env.spaces.platform,
      spaces: env.spaces,
      ports: env.ports,
      redis: async () => env.redis,
      crypto: testNoteCrypto(),
      gatewayToken: GW_TOKEN,
      serviceToken: SVC_TOKEN,
      releaseOn: () => true,
      releaseAppointmentsOn: () => true,
      now: () => currentNow,
    });

    // 1. Agendamento manual com pré-cadastro sem OTP e nota cifrada
    const manRes = await app.inject({
      method: 'POST',
      url: '/v1/tenant/appointments',
      headers: { ...ownerHeaders(tenantId, { roles: ['receptionist'], branchScope: [branchId] }), 'idempotency-key': newId() },
      payload: {
        branch_id: branchId,
        item_kind: 'service',
        item_id: fromServiceId,
        professional_id: pro1,
        start: '2026-08-10T12:00:00.000Z',
        new_consumer: { name: 'Marcos Silva', phone: '11999990000' },
        note: 'Cliente prefere silêncio',
      },
    });
    expect(manRes.statusCode).toBe(201);
    const manAppt = CreateManualAppointmentResponse.parse(manRes.json());
    expect(manAppt.state).toBe('CONFIRMADO');
    expect(env.state.preRegisteredConsumers.size).toBe(1);

    // Busca de cliente por nome e por telefone HMAC
    const searchByName = SearchTenantClientsResponse.parse(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/tenant/clients/search?q=Marcos',
          headers: ownerHeaders(tenantId, { roles: ['receptionist'], branchScope: [branchId] }),
        })
      ).json(),
    );
    expect(searchByName.items[0]?.pre_registered).toBe(true);

    const searchByPhone = SearchTenantClientsResponse.parse(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/tenant/clients/search?q=11999990000',
          headers: ownerHeaders(tenantId, { roles: ['receptionist'], branchScope: [branchId] }),
        })
      ).json(),
    );
    expect(searchByPhone.items).toHaveLength(1);
    const consumerId = searchByPhone.items[0]!.consumer_id;

    // 2. Gerente de outra filial não vê o agendamento nem a nota
    const otherMgr = await app.inject({
      method: 'GET',
      url: `/v1/tenant/appointments/${manAppt.appointment_id}`,
      headers: ownerHeaders(tenantId, { roles: ['manager'], branchScope: [otherBranchId] }),
    });
    expect(otherMgr.statusCode).toBe(403);

    const branchMgr = GetTenantAppointmentResponse.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/tenant/appointments/${manAppt.appointment_id}`,
          headers: ownerHeaders(tenantId, { roles: ['manager'], branchScope: [branchId] }),
        })
      ).json(),
    );
    expect(branchMgr.note).toBe('Cliente prefere silêncio');

    // 3. Agenda do dia e consulta interna em janela
    const agendaRes = await app.inject({
      method: 'GET',
      url: `/v1/tenant/agenda?branch_id=${branchId}&view=day&date=2026-08-10`,
      headers: ownerHeaders(tenantId, { roles: ['receptionist'], branchScope: [branchId] }),
    });
    expect(agendaRes.statusCode).toBe(200);
    const agenda = GetAgendaResponse.parse(agendaRes.json());
    expect(agenda.appointments.length).toBeGreaterThanOrEqual(1);
    expect(agenda.free_starts.length).toBeGreaterThan(0);

    const inWindowRes = await app.inject({
      method: 'GET',
      url: `/v1/internal/scheduling/appointments/in-window?branch_id=${branchId}&from=2026-08-10T11:30:00.000Z&to=2026-08-10T14:00:00.000Z`,
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId },
    });
    expect(inWindowRes.statusCode).toBe(200);
    expect(AppointmentsInWindowResponse.parse(inWindowRes.json()).count).toBe(1);

    // 4. Check-in > 30min antes -> 409; dentro de 30min -> EM_ATENDIMENTO; Check-out < mínimo "from" -> 422; >= mínimo -> CONCLUIDO
    const earlyCheckIn = await app.inject({
      method: 'POST',
      url: `/v1/tenant/appointments/${manAppt.appointment_id}/check-in`,
      headers: { ...ownerHeaders(tenantId, { roles: ['professional'], accountId: pro1 }), 'idempotency-key': newId() },
      payload: {},
    });
    expect(earlyCheckIn.statusCode).toBe(409);

    currentNow = new Date('2026-08-10T11:45:00.000Z');
    const okCheckIn = await app.inject({
      method: 'POST',
      url: `/v1/tenant/appointments/${manAppt.appointment_id}/check-in`,
      headers: { ...ownerHeaders(tenantId, { roles: ['professional'], accountId: pro1 }), 'idempotency-key': newId() },
      payload: {},
    });
    expect(okCheckIn.statusCode).toBe(200);
    expect(CheckInAppointmentResponse.parse(okCheckIn.json()).state).toBe('EM_ATENDIMENTO');

    const badCheckout = await app.inject({
      method: 'POST',
      url: `/v1/tenant/appointments/${manAppt.appointment_id}/check-out`,
      headers: { ...ownerHeaders(tenantId, { roles: ['professional'], accountId: pro1 }), 'idempotency-key': newId() },
      payload: { final_amount: { amount_cents: 10000, currency: 'BRL' } },
    });
    expect(badCheckout.statusCode).toBe(422);

    const okCheckout = await app.inject({
      method: 'POST',
      url: `/v1/tenant/appointments/${manAppt.appointment_id}/check-out`,
      headers: { ...ownerHeaders(tenantId, { roles: ['professional'], accountId: pro1 }), 'idempotency-key': newId() },
      payload: { final_amount: { amount_cents: 15000, currency: 'BRL' } },
    });
    expect(okCheckout.statusCode).toBe(200);
    const concluded = CheckOutAppointmentResponse.parse(okCheckout.json());
    expect(concluded.state).toBe('CONCLUIDO');
    expect(concluded.final_amount?.amount_cents).toBe(15000);

    // Imutabilidade de CONCLUIDO protegida por FK (scheduling_appointment_concluded_lock)
    let deleteBlocked = false;
    try {
      await env.spaces
        .tenant(tenantId)
        .deleteFrom('scheduling_appointment')
        .where('appointment_id', '=', uuidToBin(manAppt.appointment_id))
        .execute();
    } catch {
      deleteBlocked = true;
    }
    expect(deleteBlocked).toBe(true);

    // 5. Segundo agendamento: afetação, troca de profissional, no-show, correção 48h e pendentes
    const appt2 = CreateManualAppointmentResponse.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/tenant/appointments',
          headers: { ...ownerHeaders(tenantId, { roles: ['owner'] }), 'idempotency-key': newId() },
          payload: {
            branch_id: branchId,
            item_kind: 'service',
            item_id: serviceId,
            professional_id: pro1,
            start: '2026-08-10T15:00:00.000Z',
            consumer_id: consumerId,
          },
        })
      ).json(),
    );

    const affConsumer = affectedWorkforceConsumer(() => env.spaces);
    await affConsumer.handle(null, {
      event_id: newId(),
      event_type: 'workforce.availability.changed.v1',
      version: 1,
      occurred_at: currentNow.toISOString(),
      tenant_id: tenantId,
      actor: { type: 'system', id: 'sys' },
      correlation_id: newId(),
      data: { professional_id: pro1 },
    });
    const affList = ListAffectedResponse.parse(
      (await app.inject({ method: 'GET', url: '/v1/tenant/appointments/affected', headers: ownerHeaders(tenantId) })).json(),
    );
    expect(affList.items).toHaveLength(1);

    const resolveRes = ResolveAffectedAppointmentsResponse.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/v1/tenant/appointments/affected/resolve',
          headers: { ...ownerHeaders(tenantId), 'idempotency-key': newId() },
          payload: {
            items: [{ appointment_id: appt2.appointment_id, action: 'change_professional', professional_id: pro2, reason: 'Troca preventiva' }],
          },
        })
      ).json(),
    );
    expect(resolveRes.resolved).toContain(appt2.appointment_id);

    // Agenda do profissional (/v1/pro/agenda) mostra o agendamento reatribuído a pro2
    const proAgenda = GetMyAgendaResponse.parse(
      (
        await app.inject({
          method: 'GET',
          url: '/v1/pro/agenda?days=7&date=2026-08-10',
          headers: ownerHeaders(tenantId, { roles: ['professional'], accountId: pro2 }),
        })
      ).json(),
    );
    expect(proAgenda.items.some((i) => i.appointment_id === appt2.appointment_id)).toBe(true);

    // Sweep de pendentes após fim do horário + resolução por No-show e correção dentro de 48h
    currentNow = new Date('2026-08-10T16:00:00.000Z');
    const swept = await sweepPendingRecordsForTenant({ tenant: env.spaces.tenant(tenantId), now: () => currentNow });
    expect(swept).toBe(1);
    const pendings = ListPendingRecordsResponse.parse(
      (await app.inject({ method: 'GET', url: '/v1/tenant/appointments/pending-records', headers: ownerHeaders(tenantId) })).json(),
    );
    expect(pendings.items).toHaveLength(1);

    const nsRes = await app.inject({
      method: 'POST',
      url: `/v1/tenant/appointments/${appt2.appointment_id}/no-show`,
      headers: { ...ownerHeaders(tenantId, { roles: ['professional'], accountId: pro2 }), 'idempotency-key': newId() },
      payload: { reason: 'Não chegou' },
    });
    expect(nsRes.statusCode).toBe(200);
    expect(MarkAppointmentNoShowResponse.parse(nsRes.json()).state).toBe('NO_SHOW');

    // Corrige NO_SHOW para CONFIRMADO dentro de 48h
    currentNow = new Date('2026-08-11T10:00:00.000Z');
    const corrRes = await app.inject({
      method: 'POST',
      url: `/v1/tenant/appointments/${appt2.appointment_id}/correct-no-show`,
      headers: { ...ownerHeaders(tenantId, { roles: ['manager'] }), 'idempotency-key': newId() },
      payload: { target_state: 'CONFIRMADO', reason: 'Cliente aguardava na recepção' },
    });
    expect(corrRes.statusCode).toBe(200);
    expect(CorrectAppointmentNoShowResponse.parse(corrRes.json()).state).toBe('CONFIRMADO');

    const hist = GetAppointmentHistoryResponse.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/tenant/appointments/${appt2.appointment_id}/history`,
          headers: ownerHeaders(tenantId),
        })
      ).json(),
    );
    expect(hist.transitions.length).toBeGreaterThanOrEqual(4);

    await app.close();
  }, 60_000);
});
