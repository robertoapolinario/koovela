import type { Kysely } from 'kysely';
import { historyOf, type LoadedMigration, type Phase, type SchemaTarget } from '@koovela/migrations';
import { AppError } from '@koovela/platform-errors';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { MigrationRunKind, TenancyDb, TenantState } from '../db.ts';
import { transition, type Actor } from '../lifecycle/state-machine.ts';

/**
 * Resultado da migração de um tenant numa execução (spec 002, T043; REQ-TEN-033).
 *
 * Grava uma linha por domínio do alvo em `tenancy_migration_tenant_result` (data-model.md
 * `migration_tenant_result.result`), atualiza `tenancy_tenant_domain_version` com o que o schema tem
 * de fato (`t_x._migrations` é a fonte da verdade) e move o tenant:
 *   - falha num tenant `active` → `migration_pending`, com `state_reason = migration_failed` e o
 *     evento `tenancy.tenant.migration_failed.v1`;
 *   - sucesso num tenant `migration_pending` que chegou ao alvo → `active`.
 * Tenant `suspended` ou `archived` só tem o resultado registrado: o estado não muda.
 *
 * O erro guarda só estrutura, código e posição (data-model.md `migration_tenant_result.error_detail`):
 * nunca a mensagem do banco, que pode trazer valores de linha (ex.: `Duplicate entry '…'`).
 */
export const MIGRATION_FAILED_REASON = 'migration_failed';

export class InjectedMigrationFailure extends Error {
  readonly code = 'migration_injected_failure';
  constructor() {
    super('falha injetada na migração (teste)');
  }
}

export class MigrationTimeout extends Error {
  readonly code = 'migration_timeout';
  constructor(ms: number) {
    super(`migração do tenant passou de ${ms} ms`);
  }
}

export interface FailureInfo {
  readonly domain: string;
  readonly version: number;
  readonly code: string;
  readonly detail: string;
}

const SAFE_CODE = /^[A-Za-z0-9_]+$/;

/** Código e posição da falha, sem dado de linha. */
export function describeFailure(e: unknown, at: LoadedMigration | undefined, fallbackDomain: string): FailureInfo {
  const raw = (e as { code?: unknown } | null)?.code;
  const code = (typeof raw === 'string' && SAFE_CODE.test(raw) ? raw.toLowerCase() : 'error').slice(0, 64);
  const errno = (e as { errno?: unknown } | null)?.errno;
  const sqlState = (e as { sqlState?: unknown } | null)?.sqlState;
  const parts = [
    `migration=${at ? `${at.domain}/${at.name}` : '-'}`,
    at ? `phase=${at.phase}` : undefined,
    typeof errno === 'number' ? `errno=${errno}` : undefined,
    typeof sqlState === 'string' && /^[0-9A-Z]{5}$/.test(sqlState) ? `sqlstate=${sqlState}` : undefined,
  ];
  return { domain: at?.domain ?? fallbackDomain, version: at?.version ?? 0, code, detail: parts.filter(Boolean).join('; ').slice(0, 500) };
}

export type DomainVersions = Readonly<Record<string, { readonly version: number; readonly phase: Phase }>>;

/** Última versão e fase de cada domínio no schema, lidas de `_migrations`. */
export async function versionsIn(migrator: SchemaTarget, schema: string): Promise<DomainVersions> {
  const out: Record<string, { version: number; phase: Phase }> = {};
  for (const r of await historyOf(migrator, schema)) {
    if ((out[r.domain]?.version ?? -1) < r.version) out[r.domain] = { version: r.version, phase: r.phase as Phase };
  }
  return out;
}

export interface TenantAttempt {
  readonly before: DomainVersions;
  readonly after: DomainVersions;
  readonly failure?: FailureInfo | undefined;
  readonly durationMs: number;
}

export interface TenantOutcomeInput extends TenantAttempt {
  readonly runId: string;
  readonly kind: MigrationRunKind;
  readonly tenantId: string;
  /** `{ domínio: versão }` da execução (data-model.md `migration_run.target`). */
  readonly target: Readonly<Record<string, number>>;
  readonly actor: Actor;
  readonly correlationId: string;
}

const atTarget = (after: DomainVersions, target: Readonly<Record<string, number>>) => Object.entries(target).every(([d, v]) => (after[d]?.version ?? 0) === v);

export async function recordTenantOutcome(db: Kysely<TenancyDb>, o: TenantOutcomeInput): Promise<'succeeded' | 'failed'> {
  const tenant = uuidToBin(o.tenantId);
  const now = new Date();
  const rows = Object.keys(o.target).map((domain) => {
    const base = { run_id: uuidToBin(o.runId), tenant_id: tenant, domain, from_version: o.before[domain]?.version ?? 0, duration_ms: Math.round(o.durationMs) };
    if (o.failure?.domain === domain) {
      return { ...base, version: o.failure.version, result: 'failed' as const, error_code: o.failure.code, error_detail: o.failure.detail };
    }
    const version = o.after[domain]?.version ?? 0;
    const result = version === (o.before[domain]?.version ?? 0) ? ('skipped' as const) : ('succeeded' as const);
    return { ...base, version, result, error_code: null, error_detail: null };
  });

  await db.transaction().execute(async (trx) => {
    if (rows.length > 0) await trx.insertInto('tenancy_migration_tenant_result').values(rows).execute();
    for (const domain of Object.keys(o.target)) {
      const a = o.after[domain];
      if (!a) {
        // Rollback até antes da primeira migração do domínio: o tenant não tem mais o domínio.
        await trx.deleteFrom('tenancy_tenant_domain_version').where('tenant_id', '=', tenant).where('domain', '=', domain).execute();
        continue;
      }
      await trx
        .insertInto('tenancy_tenant_domain_version')
        .values({ tenant_id: tenant, domain, version: a.version, phase: a.phase, applied_at: now })
        .onDuplicateKeyUpdate({ version: a.version, phase: a.phase, applied_at: now })
        .execute();
    }
    if (!o.failure) await trx.updateTable('tenancy_tenant').set({ last_migrated_at: now }).where('tenant_id', '=', tenant).execute();
  });

  const state = (await db.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', tenant).executeTakeFirst())?.state as TenantState | undefined;
  try {
    if (o.failure && state === 'active') {
      await transition(db, {
        tenantId: o.tenantId,
        to: 'migration_pending',
        actor: o.actor,
        reason: `migração ${o.failure.domain} v${o.failure.version} falhou (${o.failure.code})`.slice(0, 500),
        correlationId: o.correlationId,
        stateReason: MIGRATION_FAILED_REASON,
        migrationFailure: { run_id: o.runId, domain: o.failure.domain, version: o.failure.version, error_code: o.failure.code },
      });
    } else if (!o.failure && state === 'migration_pending' && atTarget(o.after, o.target)) {
      await transition(db, { tenantId: o.tenantId, to: 'active', actor: o.actor, reason: 'migração concluída', correlationId: o.correlationId, stateReason: null });
    }
  } catch (e) {
    // O estado mudou no meio (ex.: suspenso pelo SRE): o resultado fica registrado e o estado, como está.
    if (!(e instanceof AppError && e.code === 'tenancy.transition_not_allowed')) throw e;
  }
  return o.failure ? 'failed' : 'succeeded';
}
