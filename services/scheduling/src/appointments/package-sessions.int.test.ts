import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '@koovela/platform-errors';
import { newId, type Envelope } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { ConfirmMyAppointmentResponse, CreateDraftAppointmentResponse } from '@koovela/sdk/zod/appointments';
import { GW_TOKEN, startSchedulingEnv, SVC_TOKEN, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import type { BalanceOp, PaymentsPort, SchedulingPorts } from '../clients/index.ts';
import { testNoteCrypto } from '../crypto.ts';
import { schedulingPlugin } from '../plugin.ts';
import { packageSessionsConsumer } from './package-sessions.ts';
import { parseFrozen } from './transition.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
}, 300_000);

afterAll(async () => {
  await env?.stop();
});

function consumerHeaders(consumerId: string, tenantId?: string) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
    [ACTOR_HEADER]: encodeActor({ kind: 'consumer', subject_id: consumerId, session_id: newId(), auth_time: Math.floor(Date.now() / 1000) }),
    ...(tenantId ? { [TENANT_HEADER]: tenantId } : {}),
    [ROLES_HEADER]: 'consumer',
  };
}

/** Livro de sessões falso com as regras da 012 que importam aqui: saldo, dono e idempotência por agendamento. */
function fakeLedger(accounts: Map<string, { consumerId: string; available: number; packageVersionId: string }>) {
  const calls: { op: BalanceOp; accountId: string; appointmentId: string; branchId?: string | undefined }[] = [];
  const done = new Set<string>();
  const port: PaymentsPort = {
    async balanceOperation({ accountId, op, appointmentId, consumerId, branchId }) {
      calls.push({ op, accountId, appointmentId, branchId });
      const acc = accounts.get(accountId);
      if (!acc || acc.consumerId !== consumerId) throw new AppError('payments.balance_not_found', 404);
      const key = `${accountId}:${op}:${appointmentId}`;
      if (done.has(key)) return { account_id: accountId, available: acc.available, package_version_id: acc.packageVersionId };
      if (op === 'reserve') {
        if (acc.available < 1) throw new AppError('payments.insufficient_balance', 409);
        acc.available -= 1;
      } else {
        if (!done.has(`${accountId}:reserve:${appointmentId}`)) throw new AppError('payments.balance_not_reserved', 409);
        if (op === 'release') acc.available += 1;
      }
      done.add(key);
      return { account_id: accountId, available: acc.available, package_version_id: acc.packageVersionId };
    },
  };
  return { port, calls };
}

describe('T057: sessão de pacote no agendamento (spec 012 US8 com a 009)', () => {
  it('rascunho com balance_account_id confirma reservando a sessão, sem cobrança, e o fim do atendimento fecha a reserva', async () => {
    const tenantId = await env.provision();
    const businessId = newId();
    const branchId = newId();
    const serviceId = newId();
    const svId = newId();
    const bpvId = newId();
    const pro1 = newId();
    const pro2 = newId();
    const consumerId = newId();
    const poorConsumer = newId();
    const thirdConsumer = newId();

    env.state.businessesByTenant.set(tenantId, [
      {
        business_id: businessId,
        name: 'Studio Bela',
        slug: 'studio-bela',
        state: 'published',
        vertical_code: 'beauty',
        cluster: 'beauty',
        category: 'hair',
        health_restrictions: false,
        price_display: 'public',
        branches: [
          {
            branch_id: branchId,
            name: 'Unidade Paulista',
            timezone: 'America/Sao_Paulo',
            state: 'active',
            address_full: 'Av. Paulista, 1000 - Bela Vista',
            neighborhood: 'Bela Vista',
            geo_point: { lat: -23.561, lng: -46.655 },
          },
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
      service_version_id: svId,
      branch_price_version_id: bpvId,
      name: 'Corte Premium',
      duration_min: 30,
      prep_min: 0,
      cleanup_min: 0,
      price_kind: 'fixed',
      price: { amount_cents: 8000n, currency: 'BRL' },
      visibility: 'public',
    });
    env.state.eligibleByBranchItem.set(`${branchId}:service:${serviceId}`, [
      {
        professional_id: pro1,
        person_id: null,
        display_name: 'Ana',
        duration_min: null,
        valid_from: '2026-01-01T00:00:00Z',
        override_version_id: newId(),
        price: { amount_cents: 9500n, currency: 'BRL' },
      },
      {
        professional_id: pro2,
        person_id: null,
        display_name: 'Bia',
        duration_min: null,
        valid_from: '2026-01-01T00:00:00Z',
      },
    ]);
    for (const p of [pro1, pro2]) {
      env.state.workIntervalsByProBranch.set(`${p}:${branchId}`, {
        version: 'v1',
        intervals: [{ start: '2026-08-10T11:00:00.000Z', end: '2026-08-10T22:00:00.000Z' }],
      });
    }

    const accountId = newId();
    const emptyAccountId = newId();
    const otherServiceAccountId = newId();
    const pkgVersion = newId();
    const otherPkgVersion = newId();
    const accounts = new Map([
      [accountId, { consumerId, available: 1, packageVersionId: pkgVersion }],
      [emptyAccountId, { consumerId: poorConsumer, available: 0, packageVersionId: pkgVersion }],
      [otherServiceAccountId, { consumerId: thirdConsumer, available: 1, packageVersionId: otherPkgVersion }],
    ]);
    const packageItems = new Map<string, { item_kind: 'service' | 'combo'; item_id: string }>([
      [pkgVersion, { item_kind: 'service', item_id: serviceId }],
      [otherPkgVersion, { item_kind: 'service', item_id: newId() }],
    ]);
    const ledger = fakeLedger(accounts);
    const ports: SchedulingPorts = {
      ...env.ports,
      payments: ledger.port,
      catalog: {
        getServiceVersionAt: (i) => env.ports.catalog.getServiceVersionAt(i),
        getComboPlan: (i) => env.ports.catalog.getComboPlan(i),
        isItemPubliclyVisible: (i) => env.ports.catalog.isItemPubliclyVisible(i),
        getPackageItem: async ({ packageVersionId }) => packageItems.get(packageVersionId) ?? null,
      },
      // Política que exige pagamento: com sessão de pacote a confirmação não passa pelo checkout.
      policy: { getActivePolicyVersion: async () => ({ policy_version_id: newId(), requires_payment: true }) },
    };

    const app: FastifyInstance = Fastify({ genReqId: () => newId() });
    await app.register(schedulingPlugin, {
      db: env.spaces.platform,
      spaces: env.spaces,
      ports,
      redis: async () => env.redis,
      crypto: testNoteCrypto(),
      gatewayToken: GW_TOKEN,
      serviceToken: SVC_TOKEN,
      releaseOn: () => true,
      releaseAppointmentsOn: () => true,
      now: () => new Date('2026-08-10T10:00:00.000Z'),
    });

    const draftFor = async (who: string, start: string, balanceAccountId: string) => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/public/studio-bela/appointments',
        headers: { ...consumerHeaders(who, tenantId), 'idempotency-key': newId() },
        payload: { branch_id: branchId, item_kind: 'service', item_id: serviceId, professional_id: pro1, start, balance_account_id: balanceAccountId },
      });
      expect({ status: res.statusCode, code: res.statusCode === 201 ? null : res.json().code }).toEqual({ status: 201, code: null });
      return CreateDraftAppointmentResponse.parse(res.json());
    };

    // 1. O rascunho guarda a conta e a reserva (o próprio id) e mostra a origem do pagamento.
    const draft = await draftFor(consumerId, '2026-08-10T12:00:00.000Z', accountId);
    expect(draft.payment_source).toEqual({ kind: 'balance', account_id: accountId });
    const row = await env.spaces
      .tenant(tenantId)
      .selectFrom('scheduling_appointment')
      .select(['frozen'])
      .where('appointment_id', '=', uuidToBin(draft.appointment_id))
      .executeTakeFirstOrThrow();
    expect(parseFrozen(row.frozen)).toMatchObject({ balance_account_id: accountId, balance_reservation_id: draft.appointment_id });
    expect(ledger.calls).toHaveLength(0);

    // 2. Confirmar reserva a sessão e vai direto a CONFIRMADO (sem PENDENTE_PAGAMENTO).
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${draft.appointment_id}/confirm`,
      headers: { ...consumerHeaders(consumerId), 'idempotency-key': newId() },
      payload: {},
    });
    expect(confirmRes.statusCode).toBe(200);
    const confirmed = ConfirmMyAppointmentResponse.parse(confirmRes.json());
    expect(confirmed.state).toBe('CONFIRMADO');
    expect(confirmed.payment_source).toEqual({ kind: 'balance', account_id: accountId });
    expect(ledger.calls).toEqual([{ op: 'reserve', accountId, appointmentId: draft.appointment_id, branchId }]);
    expect(accounts.get(accountId)!.available).toBe(0);

    // 3. Sem sessão livre: a confirmação falha com o erro da 012 e o rascunho não muda.
    const poorDraft = await draftFor(poorConsumer, '2026-08-10T14:00:00.000Z', emptyAccountId);
    const refused = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${poorDraft.appointment_id}/confirm`,
      headers: { ...consumerHeaders(poorConsumer), 'idempotency-key': newId() },
      payload: {},
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('payments.insufficient_balance');
    const poorRow = await env.spaces
      .tenant(tenantId)
      .selectFrom('scheduling_appointment')
      .select(['state'])
      .where('appointment_id', '=', uuidToBin(poorDraft.appointment_id))
      .executeTakeFirstOrThrow();
    expect(poorRow.state).toBe('RASCUNHO');

    // 4. Conta de outra pessoa: a 012 responde como inexistente.
    const stolen = await draftFor(poorConsumer, '2026-08-10T16:00:00.000Z', accountId);
    const stolenRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${stolen.appointment_id}/confirm`,
      headers: { ...consumerHeaders(poorConsumer), 'idempotency-key': newId() },
      payload: {},
    });
    expect(stolenRes.statusCode).toBe(404);
    expect(accounts.get(accountId)!.available).toBe(0);

    // 4b. Pacote de outro serviço: a reserva é devolvida e a confirmação recusa com 422.
    const wrong = await draftFor(thirdConsumer, '2026-08-10T17:00:00.000Z', otherServiceAccountId);
    const wrongRes = await app.inject({
      method: 'POST',
      url: `/v1/consumer/appointments/${wrong.appointment_id}/confirm`,
      headers: { ...consumerHeaders(thirdConsumer), 'idempotency-key': newId() },
      payload: {},
    });
    expect(wrongRes.statusCode).toBe(422);
    expect(wrongRes.json().code).toBe('scheduling.package_item_mismatch');
    expect(accounts.get(otherServiceAccountId)!.available).toBe(1);
    expect(ledger.calls.filter((c) => c.accountId === otherServiceAccountId).map((c) => c.op)).toEqual(['reserve', 'release']);

    // 5. Consumidor de eventos: concluído e não comparecimento consomem; cancelamento devolve; rascunho é ignorado.
    const consumer = packageSessionsConsumer(() => ports);
    const env0 = (eventType: string, fromState: string, frozen: Record<string, unknown>): Envelope =>
      ({
        event_id: newId(),
        event_type: eventType,
        version: 1,
        tenant_id: tenantId,
        occurred_at: new Date().toISOString(),
        actor: { type: 'staff', id: newId() },
        correlation_id: newId(),
        data: { appointment_id: draft.appointment_id, consumer_id: consumerId, branch_id: branchId, from_state: fromState, frozen },
      }) as unknown as Envelope;
    const frozenOf = (reservationId: string) => ({ balance_account_id: accountId, balance_reservation_id: reservationId });

    expect(await consumer.handle(null, env0('scheduling.appointment.completed.v1', 'EM_ATENDIMENTO', frozenOf(draft.appointment_id)))).toBe('consume');
    // Reentrega não consome de novo; cancelar depois de consumir não devolve.
    expect(await consumer.handle(null, env0('scheduling.appointment.completed.v1', 'EM_ATENDIMENTO', frozenOf(draft.appointment_id)))).toBe('consume');
    expect(accounts.get(accountId)!.available).toBe(0);
    expect(await consumer.handle(null, env0('scheduling.appointment.cancelled_by_consumer.v1', 'RASCUNHO', frozenOf(draft.appointment_id)))).toBe('ignored');
    expect(await consumer.handle(null, env0('scheduling.appointment.no_show.v1', 'CONFIRMADO', {}))).toBe('ignored');
    expect(await consumer.handle(null, env0('scheduling.appointment.cancelled_by_business.v1', 'CONFIRMADO', frozenOf(newId())))).toBe('not_reserved');

    accounts.get(accountId)!.available = 1;
    const second = newId();
    await ledger.port.balanceOperation({ tenantId, accountId, op: 'reserve', appointmentId: second, consumerId, branchId });
    expect(await consumer.handle(null, env0('scheduling.appointment.cancelled_by_consumer.v1', 'CONFIRMADO', frozenOf(second)))).toBe('release');
    expect(accounts.get(accountId)!.available).toBe(1);
    const third = newId();
    await ledger.port.balanceOperation({ tenantId, accountId, op: 'reserve', appointmentId: third, consumerId, branchId });
    expect(await consumer.handle(null, env0('scheduling.appointment.no_show.v1', 'CONFIRMADO', frozenOf(third)))).toBe('consume');
    expect(accounts.get(accountId)!.available).toBe(0);

    await app.close();
  });
});
