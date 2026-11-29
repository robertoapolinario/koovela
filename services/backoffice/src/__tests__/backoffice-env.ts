import { fileURLToPath } from 'node:url';
import type { Kysely } from 'kysely';
import { applyPending, applyTableGrants, db, ensureDomainUser, ensureSchema, loadDomainMigrations, type DbAccess } from '@koovela/migrations';
import { domainDb } from '@koovela/platform-runtime';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import type { BackofficeDb } from '../db.ts';

/**
 * Ambiente de integração do `backoffice` (spec 004): MySQL real, tabelas `backoffice_*` aplicadas pelo
 * executor da 002 em `koovela_platform`, credencial própria `svc_backoffice` com os grants por tabela
 * (só INSERT/SELECT na trilha, REQ-AUD-010).
 */
const SERVICES = fileURLToPath(new URL('../../../', import.meta.url));

export interface BackofficeEnv {
  readonly mysql: StartedMySqlContainer;
  readonly admin: DbAccess;
  readonly root: Kysely<unknown>;
  readonly db: Kysely<BackofficeDb>;
  stop(): Promise<void>;
}

export async function startBackoffice(): Promise<BackofficeEnv> {
  const mysql = await startMysql();
  const admin = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = db(admin);
  await ensureDomainUser(root, 'backoffice', 'svc_backoffice', 'pb');
  const migrations = (await loadDomainMigrations(SERVICES, 'backoffice')).filter((m) => m.space === 'koovela_platform');
  await ensureSchema(root, 'koovela_platform');
  await applyPending(admin, 'koovela_platform', migrations);
  await applyTableGrants(root, 'koovela_platform', { domains: ['backoffice'], appendOnly: new Set(migrations.flatMap((m) => m.appendOnly)) });
  process.env.MYSQL_USER_BACKOFFICE = 'svc_backoffice';
  process.env.MYSQL_PASSWORD_BACKOFFICE = 'pb';
  // A mesma conexão do processo (DomainModule.database = koovela_platform).
  const bdb = domainDb('backoffice', admin.host, admin.port, 'koovela_platform') as Kysely<BackofficeDb>;
  return {
    mysql,
    admin,
    root,
    db: bdb,
    async stop() {
      await bdb.destroy();
      await root.destroy();
      await mysql.stop();
    },
  };
}
