import { randomUUID } from 'node:crypto';
import { db as openMigrationDb } from '@koovela/migrations';
import {
  ACTOR_HEADER,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
} from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { up as upPlatformOutbox } from '../../../platform/migrations/0001_pings_and_outbox.ts';
import { up as upPlatform0003 } from '../../migrations/0003_platform.ts';
import { resolveCheckoutSplitPlan } from '../checkout/split-context.ts';
import { MissingFeeConfigError } from './config.ts';
import { loadActiveFeeConfig } from './repository.ts';
import { registerAdminFeeRoutes } from '../http/admin-fees.ts';

/**
 * T013 / T071 (012): persistência de configuração versionada de taxas em
 * `koovela_platform.payments_fee_config_version` com dupla aprovação (UUIDs 36 chars em CHAR(26)),
 * bloqueio de sessão de suporte, histórico preservado, auditoria financeira e fail-closed sem versão ativa.
 */
const GW = 'fee-config-int-gw';
const ADMIN_A = '0194f3a1-0000-7000-8000-0000000000a1';
const ADMIN_B = '0194f3a1-0000-7000-8000-0000000000b2';

function adminHeaders(subjectId: string, role: 'finance_ops' | 'sre' = 'finance_ops', supportSessionId?: string) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW,
    [ACTOR_HEADER]: encodeActor({
      kind: supportSessionId ? 'support' : 'platform_admin',
      subject_id: subjectId,
      session_id: randomUUID(),
      auth_time: Math.floor(Date.now() / 1000),
      ...(supportSessionId ? { support_session_id: supportSessionId } : {}),
    }),
    [ROLES_HEADER]: supportSessionId ? `${role},support` : role,
    'x-request-id': randomUUID(),
    'x-correlation-id': randomUUID(),
  };
}

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let platformDb: Kysely<any>;
let app: FastifyInstance;

beforeAll(async () => {
  mysql = await startMysql();
  const conn = {
    host: mysql.getHost(),
    port: mysql.getPort(),
    user: 'root',
    password: 'test-root',
  };
  const root = openMigrationDb(conn);
  await sql`CREATE DATABASE IF NOT EXISTS fee_cfg_platform`.execute(root);
  await root.destroy();

  platformDb = openMigrationDb({ ...conn, database: 'fee_cfg_platform' } as never) as never;
  await sql`USE fee_cfg_platform`.execute(platformDb);
  await upPlatformOutbox(platformDb);
  await upPlatform0003(platformDb);

  app = Fastify();
  registerAdminFeeRoutes(app, {
    gatewayToken: () => GW,
    platformDb,
  });
  await app.ready();
}, 180_000);

afterAll(async () => {
  await app?.close();
  await platformDb?.destroy();
  await mysql?.stop();
});

describe('fee config persistence & dual approval (T013/T071)', () => {
  let v1Id = '';

  it('falha fechado sem versão ativa aprovada e checkout recusa com 503 payments.fee_config_missing', async () => {
    await expect(loadActiveFeeConfig(platformDb, new Date())).rejects.toThrow(MissingFeeConfigError);

    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/payments/fee-config',
      headers: adminHeaders(ADMIN_A),
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json()).toEqual({ active: null, versions: [] });

    await expect(
      resolveCheckoutSplitPlan(
        { tenantDb: platformDb, platformDb },
        { businessId: 'biz-unused', amountCents: 10_000n },
      ),
    ).rejects.toMatchObject({ code: 'payments.fee_config_missing', status: 503 });
  });

  it('bloqueia sessão de suporte em PUT e POST /approve com 403', async () => {
    const putRes = await app.inject({
      method: 'PUT',
      url: '/v1/admin/payments/fee-config',
      headers: adminHeaders(ADMIN_A, 'finance_ops', randomUUID()),
      payload: {
        take_rate_bps: 500,
        booking_fee_cents: 100,
        idle_fee_bps: 200,
        valid_from: '2026-01-01T00:00:00.000Z',
      },
    });
    expect(putRes.statusCode).toBe(403);

    const approveRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/payments/fee-config/fcv_nonexistent/approve',
      headers: adminHeaders(ADMIN_B, 'finance_ops', randomUUID()),
    });
    expect(approveRes.statusCode).toBe(403);
  });

  it('persiste proposta com UUID de 36 chars como pending_approval sem entrar em vigor antes da 2ª aprovação', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/v1/admin/payments/fee-config',
      headers: adminHeaders(ADMIN_A, 'finance_ops'),
      payload: {
        take_rate_bps: 500,
        booking_fee_cents: 100,
        idle_fee_bps: 200,
        valid_from: '2026-01-01T00:00:00.000Z',
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      take_rate_bps: 500,
      booking_fee_cents: 100,
      idle_fee_bps: 200,
      valid_from: '2026-01-01T00:00:00.000Z',
      approved_by_first: ADMIN_A,
      approved_by_second: null,
      status: 'pending_approval',
    });
    v1Id = body.id;

    // Confirma persistência real na coluna CHAR(26) do MySQL
    const dbRow = await platformDb
      .selectFrom('payments_fee_config_version')
      .selectAll()
      .where('id', '=', v1Id)
      .executeTakeFirstOrThrow();
    expect(String(dbRow.approved_by_first)).toHaveLength(26);
    expect(String(dbRow.approved_by_second)).toBe('');

    // Versão pendente NÃO entra em vigor
    await expect(loadActiveFeeConfig(platformDb, new Date('2026-06-01T00:00:00.000Z'))).rejects.toThrow(
      MissingFeeConfigError,
    );
    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/payments/fee-config',
      headers: adminHeaders(ADMIN_A),
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().active).toBeNull();
    expect(listRes.json().versions).toHaveLength(1);
  });

  it('rejeita auto-aprovação do mesmo ator com 409 payments.dual_approval_same_actor', async () => {
    const sameRes = await app.inject({
      method: 'POST',
      url: `/v1/admin/payments/fee-config/${v1Id}/approve`,
      headers: adminHeaders(ADMIN_A, 'finance_ops'),
    });
    expect(sameRes.statusCode).toBe(409);
    expect(sameRes.json()).toMatchObject({ code: 'payments.dual_approval_same_actor' });

    // Continua sem versão ativa
    await expect(loadActiveFeeConfig(platformDb, new Date('2026-06-01T00:00:00.000Z'))).rejects.toThrow(
      MissingFeeConfigError,
    );
  });

  it('aprova com 2º ator distinto, entra em vigor, rejeita re-aprovação (409) e 404 para id inexistente, e grava auditoria financeira', async () => {
    const missingRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/payments/fee-config/fcv_missing_00000000000000/approve',
      headers: adminHeaders(ADMIN_B, 'sre'),
    });
    expect(missingRes.statusCode).toBe(404);
    expect(missingRes.json()).toMatchObject({ code: 'payments.not_found' });

    const approveRes = await app.inject({
      method: 'POST',
      url: `/v1/admin/payments/fee-config/${v1Id}/approve`,
      headers: adminHeaders(ADMIN_B, 'sre'),
    });
    expect(approveRes.statusCode, approveRes.body).toBe(200);
    expect(approveRes.json()).toMatchObject({
      id: v1Id,
      approved_by_first: ADMIN_A,
      approved_by_second: ADMIN_B,
      status: 'approved',
    });

    // Re-aprovar a mesma versão retorna 409 payments.fee_config_already_approved
    const dupRes = await app.inject({
      method: 'POST',
      url: `/v1/admin/payments/fee-config/${v1Id}/approve`,
      headers: adminHeaders(ADMIN_B, 'sre'),
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json()).toMatchObject({ code: 'payments.fee_config_already_approved' });

    // Agora entra em vigor para datas >= valid_from
    const active = await loadActiveFeeConfig(platformDb, new Date('2026-06-01T00:00:00.000Z'));
    expect(active.id).toBe(v1Id);
    expect(active.takeRateBps).toBe(500);
    expect(active.bookingFeeCents.cents).toBe(100n);
    expect(active.idleFeeBps).toBe(200);
    expect(active.approvedByFirst).toBe(ADMIN_A);
    expect(active.approvedBySecond).toBe(ADMIN_B);

    // Antes de valid_from continua sem versão ativa
    await expect(loadActiveFeeConfig(platformDb, new Date('2025-12-31T23:59:59.000Z'))).rejects.toThrow(
      MissingFeeConfigError,
    );

    // Auditoria financeira registrada para proposta e aprovação
    const outboxRows = await platformDb
      .selectFrom('platform_outbox')
      .select(['event_type', 'exchange', 'payload'])
      .where('event_type', '=', 'audit.record.appended.v1')
      .execute();
    expect(outboxRows.length).toBeGreaterThanOrEqual(2);
    const records = outboxRows.map((r) => {
      const env = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload;
      return env.data.record as {
        category: string;
        action: string;
        source_domain: string;
        target: { id: string };
        details: { step: string };
      };
    });
    expect(
      records.some(
        (rec) =>
          rec.category === 'financial' &&
          rec.action === 'payments.fee_config.update' &&
          rec.source_domain === 'payments' &&
          rec.target?.id === v1Id &&
          rec.details?.step === 'propose',
      ),
    ).toBe(true);
    expect(
      records.some(
        (rec) =>
          rec.category === 'financial' &&
          rec.action === 'payments.fee_config.update' &&
          rec.source_domain === 'payments' &&
          rec.target?.id === v1Id &&
          rec.details?.step === 'approve',
      ),
    ).toBe(true);
  });

  it('preserva histórico versionado e não ativa versão futura antes de valid_from', async () => {
    const futureDate = '2029-01-01T00:00:00.000Z';
    const propRes = await app.inject({
      method: 'PUT',
      url: '/v1/admin/payments/fee-config',
      headers: adminHeaders(ADMIN_B, 'sre'),
      payload: {
        take_rate_bps: 750,
        booking_fee_cents: 250,
        idle_fee_bps: 300,
        valid_from: futureDate,
      },
    });
    expect(propRes.statusCode).toBe(200);
    const v2Id = propRes.json().id as string;

    const appRes = await app.inject({
      method: 'POST',
      url: `/v1/admin/payments/fee-config/${v2Id}/approve`,
      headers: adminHeaders(ADMIN_A, 'finance_ops'),
    });
    expect(appRes.statusCode).toBe(200);

    // Em 2026 continua ativa a v1
    const active2026 = await loadActiveFeeConfig(platformDb, new Date('2026-06-01T00:00:00.000Z'));
    expect(active2026.id).toBe(v1Id);

    // A partir de 2029 ativa a v2
    const active2029 = await loadActiveFeeConfig(platformDb, new Date('2029-01-01T00:00:00.000Z'));
    expect(active2029.id).toBe(v2Id);
    expect(active2029.takeRateBps).toBe(750);
    expect(active2029.bookingFeeCents.cents).toBe(250n);

    // Histórico mantém ambas as versões ordenadas por valid_from DESC
    const listRes = await app.inject({
      method: 'GET',
      url: '/v1/admin/payments/fee-config',
      headers: adminHeaders(ADMIN_A),
    });
    expect(listRes.statusCode).toBe(200);
    const listBody = listRes.json();
    expect(listBody.versions.map((v: { id: string }) => v.id)).toEqual([v2Id, v1Id]);
    expect(listBody.active.id).toBe(v1Id);
  });

  it('valida bps no intervalo matemático 0..10000 e aceita justification curta não vazia', async () => {
    const tooHighRes = await app.inject({
      method: 'PUT',
      url: '/v1/admin/payments/fee-config',
      headers: adminHeaders(ADMIN_A, 'finance_ops'),
      payload: {
        take_rate_bps: 10001,
        booking_fee_cents: 0,
        idle_fee_bps: 0,
        valid_from: '2030-01-01T00:00:00.000Z',
      },
    });
    expect(tooHighRes.statusCode).toBe(422);

    const overFiftyPctRes = await app.inject({
      method: 'PUT',
      url: '/v1/admin/payments/fee-config',
      headers: adminHeaders(ADMIN_A, 'finance_ops'),
      payload: {
        take_rate_bps: 6000,
        booking_fee_cents: 0,
        idle_fee_bps: 6000,
        valid_from: '2030-01-01T00:00:00.000Z',
        justification: 'ok',
      },
    });
    expect(overFiftyPctRes.statusCode, overFiftyPctRes.body).toBe(200);
    expect(overFiftyPctRes.json()).toMatchObject({
      take_rate_bps: 6000,
      idle_fee_bps: 6000,
      status: 'pending_approval',
    });
  });
});
