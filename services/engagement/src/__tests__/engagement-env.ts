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
import { createEnvelope, newId, type Envelope } from '@koovela/platform-outbox';
import { ACTOR_HEADER, createTenancyDb, encodeActor, GATEWAY_TOKEN_HEADER, schemaNameFor, type ActorKind } from '@koovela/platform-tenancy';
import { startMysql } from '@koovela/testing/containers';
import { spacesFrom, type EngagementSpaces } from '../tenant-db.ts';

const SERVICES = fileURLToPath(new URL('../../../', import.meta.url));

export const GW_TOKEN = 'g'.repeat(40);

export const actorHeaders = (kind: ActorKind, subjectId: string): Record<string, string> => ({
  [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
  [ACTOR_HEADER]: encodeActor({ kind, subject_id: subjectId, session_id: newId(), auth_time: Math.floor(Date.now() / 1000) }),
});

export interface EngagementEnv {
  readonly root: Kysely<unknown>;
  /** Conexões novas com a credencial do domínio, como as de um processo que acabou de subir. */
  openSpaces(): EngagementSpaces;
  provision(tenantId?: string): Promise<string>;
  stop(): Promise<void>;
}

/** MySQL real, com as migrações e as permissões do domínio `engagement`. */
export async function startEngagementEnv(): Promise<EngagementEnv> {
  const mysql = await startMysql();
  const admin: DbAccess = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = db(admin);
  await ensureDomainUser(root, 'engagement', 'svc_engagement', 'pw');
  const all = await loadDomainMigrations(SERVICES, 'engagement');
  await ensureSchema(root, 'koovela_platform');
  await applyPending(admin, 'koovela_platform', globalMigrationsOf(all));
  await applyTableGrants(root, 'koovela_platform', { domains: ['engagement'] });
  // Para os consumidores de `domainModule`, que abrem a própria conexão.
  process.env.MYSQL_HOST = admin.host;
  process.env.MYSQL_PORT = String(admin.port);
  process.env.MYSQL_USER_ENGAGEMENT = 'svc_engagement';
  process.env.MYSQL_PASSWORD_ENGAGEMENT = 'pw';

  const opened: EngagementSpaces[] = [];
  return {
    root,
    openSpaces() {
      const spaces = spacesFrom(createTenancyDb<unknown>({ domain: 'engagement', host: admin.host, port: admin.port, poolSize: 5 }));
      opened.push(spaces);
      return spaces;
    },
    async provision(tenantId = newId()) {
      const schema = schemaNameFor(tenantId);
      await ensureSchema(root, schema);
      await applyPending(admin, schema, tenantMigrationsOf(all));
      await applyTableGrants(root, schema, { domains: ['engagement'] });
      return tenantId;
    },
    async stop() {
      for (const s of opened) await s.destroy().catch(() => undefined);
      await root.destroy();
      await mysql.stop();
    },
  };
}

/** Fatos de um agendamento, do jeito que os eventos da 009 os trazem. */
export interface Appointment {
  readonly tenantId: string;
  readonly appointmentId: string;
  readonly consumerId: string;
  readonly businessId: string;
  readonly branchId: string;
  readonly professionalId: string;
  readonly startAt: Date;
}

export function appointment(tenantId: string, over: Partial<Appointment> = {}): Appointment {
  return { tenantId, appointmentId: newId(), consumerId: newId(), businessId: newId(), branchId: newId(), professionalId: newId(), startAt: new Date('2026-11-28T13:00:00Z'), ...over };
}

export function appointmentEvent(a: Appointment, event: string, toState: string, occurredAt: Date): Envelope {
  const env = createEnvelope({
    event_type: `scheduling.appointment.${event}.v1`,
    tenant_id: a.tenantId,
    actor: { type: 'user', id: newId() },
    correlation_id: newId(),
    data: {
      appointment_id: a.appointmentId, business_id: a.businessId, branch_id: a.branchId, consumer_id: a.consumerId, professional_id: a.professionalId, item_kind: 'service', item_id: newId(),
      from_state: 'CONFIRMADO', to_state: toState, start_at: a.startAt.toISOString(), end_at: new Date(a.startAt.getTime() + 3_600_000).toISOString(), timezone: 'America/Sao_Paulo', origin: 'link',
    },
  });
  return { ...env, occurred_at: occurredAt.toISOString() };
}
export const completedEvent = (a: Appointment, at: Date): Envelope => appointmentEvent(a, 'completed', 'CONCLUIDO', at);

/** Eventos ainda no outbox do tenant, na ordem em que foram gravados. */
export async function outboxOf(spaces: EngagementSpaces, tenantId: string): Promise<{ exchange: string; env: Envelope }[]> {
  const db = spaces.tenant(tenantId) as unknown as Kysely<{ engagement_outbox: { event_id: string; exchange: string; payload: unknown } }>;
  const rows = await db.selectFrom('engagement_outbox').selectAll().orderBy('event_id').execute();
  return rows.map((r) => ({ exchange: r.exchange, env: (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as Envelope }));
}
