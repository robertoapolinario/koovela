import { createHmac } from 'node:crypto';
import { db as openMigrationDb, provisionDomain, schemaFor } from '@koovela/migrations';
import {
  ACTOR_HEADER,
  encodeActor,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
  schemaNameFor,
} from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildCore } from '../../../runtimes/core/src/app.ts';
import { up as upTenant } from '../migrations/0001_tenant.ts';
import { up as upOutbox } from '../migrations/0004_outbox_columns.ts';
import { up as upPayeeOwnerId } from '../migrations/0017_payee_owner_id.ts';
import { domainModule, sharedSpaces } from './index.ts';

const GW = 'core-wiring-gw-token';
const WEBHOOK_SECRET = 'core-wiring-webhook-secret';
const TENANT_ID = '01900000-0000-7000-8000-000000000001';
const TENANT_SCHEMA = schemaNameFor(TENANT_ID);

const OWNER_ACTOR = encodeActor({
  kind: 'staff',
  subject_id: '01900000-0000-7000-8000-000000000010',
  tenant_id: TENANT_ID,
  auth_time: Math.floor(Date.now() / 1000),
  session_id: '01900000-0000-7000-8000-000000000011',
});

const ADMIN_ACTOR = encodeActor({
  kind: 'platform_admin',
  subject_id: '01900000-0000-7000-8000-000000000099',
  auth_time: Math.floor(Date.now() / 1000),
  session_id: '01900000-0000-7000-8000-000000000098',
});

let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let tenantDbDirect: Kysely<any>;
let core: FastifyInstance;

beforeAll(async () => {
  mysql = await startMysql();
  const admin = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };

  const root = openMigrationDb(admin);
  await provisionDomain(root, 'payments', 'svc_payments', 'pw');
  await sql`CREATE DATABASE IF NOT EXISTS ${sql.id(TENANT_SCHEMA)}`.execute(root);
  await sql`GRANT ALL PRIVILEGES ON ${sql.id(TENANT_SCHEMA)}.* TO 'svc_payments'@'%'`.execute(root);
  await root.destroy();

  tenantDbDirect = openMigrationDb({ ...admin, database: TENANT_SCHEMA } as never) as never;
  await sql`USE ${sql.id(TENANT_SCHEMA)}`.execute(tenantDbDirect);
  await upTenant(tenantDbDirect);
  await upOutbox(tenantDbDirect);
  await upPayeeOwnerId(tenantDbDirect);

  process.env.MYSQL_HOST = mysql.getHost();
  process.env.MYSQL_PORT = String(mysql.getPort());
  process.env.MYSQL_USER_PAYMENTS = 'svc_payments';
  process.env.MYSQL_PASSWORD_PAYMENTS = 'pw';
  process.env.PSP_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.GATEWAY_SERVICE_TOKEN = GW;

  db = openMigrationDb({ ...admin, user: 'svc_payments', password: 'pw' }, schemaFor('payments'));
  core = await buildCore([domainModule], () => db, undefined, { gatewayToken: GW });
}, 120_000);

afterAll(async () => {
  await core?.close();
  await sharedSpaces().destroy().catch(() => {});
  await tenantDbDirect?.destroy();
  await db?.destroy();
  await mysql?.stop();
});

describe('core runtime wiring — @koovela/svc-payments (012-ligacao)', () => {
  it('GET /livez inclui payments nos domínios ativos', async () => {
    const res = await core.inject({ method: 'GET', url: '/livez' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', domains: ['payments'] });
  });

  it('POST /v1/tenant/payees responde pelo runtime core e persiste no schema do tenant', async () => {
    const res = await core.inject({
      method: 'POST',
      url: '/v1/tenant/payees',
      headers: {
        [GATEWAY_TOKEN_HEADER]: GW,
        'x-tenant-id': TENANT_ID,
        [ACTOR_HEADER]: OWNER_ACTOR,
        [ROLES_HEADER]: 'owner',
        'x-request-id': '01900000-0000-7000-8000-000000000020',
        'x-correlation-id': '01900000-0000-7000-8000-000000000030',
      },
      payload: {
        level: 'business',
        owner_ref: 'biz-core-1',
        holder_kind: 'pj',
        holder_name: 'Salão Core LTDA',
        holder_document: '12345678000199',
        bank_account: {
          bank_code: '001',
          branch: '0001',
          account: '98765',
          type: 'checking',
        },
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { payee_id: string; state: string };
    expect(body.state).toBe('under_review');

    const row = await tenantDbDirect
      .selectFrom('payments_payee')
      .select(['id', 'state', 'holder_document'])
      .where('id', '=', body.payee_id)
      .executeTakeFirstOrThrow();
    expect(row.state).toBe('under_review');
    expect(row.holder_document).not.toContain('12345678000199');
  });

  it('GET /v1/admin/payments/fee-config responde pelo runtime core (200 com finance_ops, 403 sem papel)', async () => {
    const forbidden = await core.inject({
      method: 'GET',
      url: '/v1/admin/payments/fee-config',
    });
    expect(forbidden.statusCode).toBe(403);

    const ok = await core.inject({
      method: 'GET',
      url: '/v1/admin/payments/fee-config',
      headers: {
        [GATEWAY_TOKEN_HEADER]: GW,
        [ACTOR_HEADER]: ADMIN_ACTOR,
        [ROLES_HEADER]: 'finance_ops',
      },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ active: null, versions: [] });
  });

  it('POST /v1/webhooks/psp/fake responde pelo runtime core (200 HMAC válido + deduplicação, 401 inválido)', async () => {
    const payload = {
      id: 'ev-core-wiring-1',
      type: 'payment.approved',
      occurredAt: '2026-12-16T12:00:00Z',
      payload: { pspPaymentRef: 'pay-core-1' },
    };

    const invalid = await core.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: { 'x-psp-signature': 'invalid-hmac' },
      payload,
    });
    expect(invalid.statusCode).toBe(401);

    const sig = createHmac('sha256', WEBHOOK_SECRET).update(JSON.stringify(payload)).digest('hex');

    const first = await core.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: { 'x-psp-signature': sig },
      payload,
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().deduplicated).toBe(false);

    const replay = await core.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: { 'x-psp-signature': sig },
      payload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().deduplicated).toBe(true);
  });
});
