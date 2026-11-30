import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { Kysely } from 'kysely';
import { applyPending, applyTableGrants, db, ensureDomainUser, ensureSchema, generateBaseline, loadDomainMigrations, tenantMigrationsOf, type Baseline, type DbAccess } from '@koovela/migrations';
import { hmacKeys } from '@koovela/platform-crypto';
import { newId } from '@koovela/platform-outbox';
import { createTenancyDb } from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { openTenancyCrypto, type TenancyCrypto } from '../crypto.ts';
import { provisionWithRetry, requestProvisioning } from '../provisioning/provision.ts';
import { spacesFrom, type Spaces } from '../tenant-db.ts';
import type { Geocoder } from '../branches/address.ts';
import type { Caller } from '../business/context.ts';

/**
 * Ambiente de integração da spec 005: MySQL real; registro (`koovela_platform`) e projeção
 * (`koovela_projections`) aplicados pelo executor com os grants por tabela; baseline de tenant do
 * `tenancy` (0006) e tenants provisionados de verdade; credencial própria `svc_tenancy` pelo
 * resolvedor; cifra com chaves só do teste; geocodificador falso (sem rede).
 */
const SERVICES = fileURLToPath(new URL('../../../', import.meta.url));

export interface BusinessEnv {
  readonly mysql: StartedMySqlContainer;
  readonly admin: DbAccess;
  readonly root: Kysely<unknown>;
  readonly spaces: Spaces;
  readonly crypto: TenancyCrypto;
  readonly baselines: readonly Baseline[];
  readonly geocoder: Geocoder & { readonly calls: { visibility: string; number: string | null }[] };
  provision(tenantId?: string): Promise<string>;
  stop(): Promise<void>;
}

export function fakeGeocoder(): BusinessEnv['geocoder'] {
  const calls: { visibility: string; number: string | null }[] = [];
  return {
    calls,
    async locate(a, v) {
      calls.push({ visibility: v, number: (a.number as string | null) ?? null });
      return a.cep === '00000000' ? null : { lat: -23.5614, lng: -46.6559 };
    },
    async centroid() {
      return { lat: -23.56, lng: -46.65 };
    },
  };
}

export async function startBusinessEnv(): Promise<BusinessEnv> {
  const mysql = await startMysql();
  const admin = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = db(admin);
  await ensureDomainUser(root, 'tenancy', 'svc_tenancy', 'pt');
  await ensureDomainUser(root, 'gateway', 'svc_gateway', 'pg');
  const all = await loadDomainMigrations(SERVICES, 'tenancy');
  for (const space of ['koovela_platform', 'koovela_projections'] as const) {
    const ms = all.filter((m) => m.space === space);
    await ensureSchema(root, space);
    await applyPending(admin, space, ms);
    await applyTableGrants(root, space, { domains: ['tenancy', 'platform', 'gateway'], appendOnly: new Set(ms.flatMap((m) => m.appendOnly)) });
  }
  const baselines = [await generateBaseline(admin, 'koovela_baseline_tenancy', tenantMigrationsOf(all))];
  process.env.MYSQL_USER_TENANCY = 'svc_tenancy';
  process.env.MYSQL_PASSWORD_TENANCY = 'pt';
  const resolver = createTenancyDb<unknown>({ domain: 'tenancy', host: admin.host, port: admin.port, poolSize: 20 });
  const spaces = spacesFrom(resolver);
  const crypto = await openTenancyCrypto(spaces.platform, randomBytes(32), hmacKeys({ phone: randomBytes(32), email: randomBytes(32), cpf: randomBytes(32), otp: randomBytes(32) }));
  return {
    mysql,
    admin,
    root,
    spaces,
    crypto,
    baselines,
    geocoder: fakeGeocoder(),
    async provision(tenantId = newId()) {
      const req = await requestProvisioning(spaces.platform, { tenantId, idempotencyKey: newId(), synthetic: true, actor: { type: 'sre', id: 'teste-005' }, correlationId: newId() });
      const r = await provisionWithRetry({ db: spaces.platform, migrator: admin, baselines, backoffMs: 10 }, req.request_id);
      if (r !== 'succeeded') throw new Error(`provisionamento: ${r}`);
      return tenantId;
    },
    async stop() {
      await resolver.destroy();
      await root.destroy();
      await mysql.stop();
    },
  };
}

export const ownerOf = (tenantId: string, extra: Partial<Caller> = {}): Caller => ({ accountId: newId(), tenantId, roles: ['owner'], branchScope: null, ip: '203.0.113.7', device: 'Teste/1.0', requestId: newId(), correlationId: newId(), ...extra });
