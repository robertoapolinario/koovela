import { fileURLToPath } from 'node:url';
import type { Kysely } from 'kysely';
import {
  applyPending,
  applyTableGrants,
  db,
  ensureDomainUser,
  ensureSchema,
  globalMigrationsOf,
  loadDomainMigrations,
  tenantMigrationsOf,
  type DbAccess,
} from '@koovela/migrations';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, createTenancyDb, encodeActor, GATEWAY_TOKEN_HEADER, schemaNameFor, type ActorKind } from '@koovela/platform-tenancy';
import { startMysql } from '@koovela/testing/containers';
import { spacesFrom, type NotificationSpaces } from '../tenant-db.ts';

const SERVICES = fileURLToPath(new URL('../../../', import.meta.url));

export const GW_TOKEN = 'g'.repeat(40);

export const actorHeaders = (kind: ActorKind, subjectId: string): Record<string, string> => ({
  [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
  [ACTOR_HEADER]: encodeActor({ kind, subject_id: subjectId, session_id: newId(), auth_time: Math.floor(Date.now() / 1000) }),
});

export interface NotificationEnv {
  readonly root: Kysely<unknown>;
  /** Conexões novas com a credencial do domínio, como as de um processo que acabou de subir. */
  openSpaces(): NotificationSpaces;
  provision(tenantId?: string): Promise<string>;
  stop(): Promise<void>;
}

/** MySQL real, com as migrações e as permissões do domínio `notification`. */
export async function startNotificationEnv(): Promise<NotificationEnv> {
  const mysql = await startMysql();
  const admin: DbAccess = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = db(admin);
  await ensureDomainUser(root, 'notification', 'svc_notification', 'pw');
  const all = await loadDomainMigrations(SERVICES, 'notification');
  await ensureSchema(root, 'koovela_platform');
  await applyPending(admin, 'koovela_platform', globalMigrationsOf(all));
  await applyTableGrants(root, 'koovela_platform', { domains: ['notification'] });
  process.env.MYSQL_USER_NOTIFICATION = 'svc_notification';
  process.env.MYSQL_PASSWORD_NOTIFICATION = 'pw';

  const opened: NotificationSpaces[] = [];
  return {
    root,
    openSpaces() {
      const spaces = spacesFrom(createTenancyDb<unknown>({ domain: 'notification', host: admin.host, port: admin.port, poolSize: 5 }));
      opened.push(spaces);
      return spaces;
    },
    async provision(tenantId = newId()) {
      const schema = schemaNameFor(tenantId);
      await ensureSchema(root, schema);
      await applyPending(admin, schema, tenantMigrationsOf(all));
      await applyTableGrants(root, schema, { domains: ['notification'] });
      return tenantId;
    },
    async stop() {
      for (const s of opened) await s.destroy().catch(() => undefined);
      await root.destroy();
      await mysql.stop();
    },
  };
}
