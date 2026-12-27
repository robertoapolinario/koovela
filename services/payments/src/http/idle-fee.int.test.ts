import { db as openMigrationDb } from '@koovela/migrations';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { GetIdleFeeResponse } from '@koovela/sdk/zod/payments';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { up as upPlatform0003 } from '../../migrations/0003_platform.ts';
import { registerIdleFeeRoute } from './idle-fee.ts';

/** Percentual da taxa de horário ocioso que a 014 mostra na P08 (REQ-FIL-034): só a configuração com as duas aprovações. */
const TOKEN = 's'.repeat(40);
let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let platformDb: Kysely<any>;
let app: FastifyInstance;

beforeAll(async () => {
  mysql = await startMysql();
  const conn = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = openMigrationDb(conn);
  await sql`CREATE DATABASE idle_fee_platform`.execute(root);
  await root.destroy();
  platformDb = openMigrationDb({ ...conn, database: 'idle_fee_platform' } as never) as never;
  await sql`USE idle_fee_platform`.execute(platformDb);
  await upPlatform0003(platformDb);
  app = Fastify();
  registerIdleFeeRoute(app, { platformDb, tenantDb: () => platformDb, serviceToken: () => TOKEN, now: () => new Date('2026-08-03T13:00:00.000Z') });
}, 180_000);
afterAll(async () => {
  await app?.close();
  await platformDb?.destroy();
  await mysql?.stop();
});

const get = (token: string) => app.inject({ method: 'GET', url: '/v1/internal/payments/idle-fee', headers: { authorization: `Bearer ${token}` } });
const add = (id: string, validFrom: string, bps: number, second: string) =>
  platformDb
    .insertInto('payments_fee_config_version')
    .values({ id, take_rate_bps: 500, booking_fee_cents: 100, idle_fee_bps: bps, valid_from: new Date(validFrom), approved_by_first: 'a'.repeat(26), approved_by_second: second, created_at: new Date(validFrom) })
    .execute();

it('recusa quem não é serviço; sem configuração aprovada responde nulo; depois, o percentual vigente', async () => {
  expect((await get('x')).statusCode).toBeGreaterThanOrEqual(400);
  await add('1'.repeat(26), '2026-01-01T00:00:00.000Z', 900, '');
  const none = await get(TOKEN);
  expect([none.statusCode, GetIdleFeeResponse.parse(none.json())]).toEqual([200, { idle_fee_bps: null }]);

  await add('2'.repeat(26), '2026-02-01T00:00:00.000Z', 1000, 'b'.repeat(26));
  await add('3'.repeat(26), '2026-12-01T00:00:00.000Z', 1500, 'b'.repeat(26));
  expect((await get(TOKEN)).json()).toEqual({ idle_fee_bps: 1000 });
});
