import type { Kysely } from 'kysely';
import { tenantMigrationsOf, type LoadedMigration } from '@koovela/migrations';
import { loadKeys } from '@koovela/platform-config';
import { AppError } from '@koovela/platform-errors';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { TenancyDb } from '../db.ts';
import { TENANCY_EXCHANGE } from '../lifecycle/state-machine.ts';
import type { MigrationDeps, RunSummary } from '../migration-runs/orchestrator.ts';
import { reprocessRun } from '../migration-runs/reprocess.ts';
import { rollbackRun } from '../migration-runs/rollback.ts';
import { migratorFromConfig } from '../provisioning/job.ts';
import { OPS_ACTION_EVENT } from './service.ts';

/**
 * Execução das ações `reprocess` e `rollback` pedidas pela tela G03 (spec 002, T071), no `workers`.
 * O pedido já está em `ops_action_log` (mesma transação do evento). Roda o orquestrador com as
 * migrações embutidas no bundle (`@koovela/migrations/bundled`), que são as do repositório.
 *
 * Outra execução no ar (`tenancy.migration_run_in_progress`): a mensagem volta para a fila e é
 * tentada de novo. Recusa definitiva (rollback que não é o último, `contract`, execução
 * desconhecida): a mensagem é concluída com o código, e o operador vê pela lista de execuções que
 * nada novo começou.
 */
export const opsActionTopology: Topology = {
  exchange: TENANCY_EXCHANGE,
  queue: 'tenancy.ops-actions',
  bindings: [OPS_ACTION_EVENT],
  dlq: 'tenancy.ops-actions.dlq',
};

export interface OpsActionJobOptions {
  /** Testes: dependências do orquestrador (senão, da configuração e do bundle). */
  readonly deps?: (db: Kysely<TenancyDb>, operator: string) => Promise<MigrationDeps>;
}

async function depsFromConfig(db: Kysely<TenancyDb>, operator: string): Promise<MigrationDeps> {
  const cfg = loadKeys(['KOOVELA_ENV', 'MIGRATION_PARALLELISM', 'MIGRATION_TENANT_TIMEOUT_MS', 'MIGRATION_CANARY_PCT']);
  const { BUNDLED_MIGRATIONS } = (await import('@koovela/migrations/bundled')) as { BUNDLED_MIGRATIONS: readonly LoadedMigration[] };
  return {
    db,
    migrator: migratorFromConfig(),
    migrations: tenantMigrationsOf(BUNDLED_MIGRATIONS),
    environment: cfg.KOOVELA_ENV,
    actor: { type: 'sre', id: operator },
    parallelism: cfg.MIGRATION_PARALLELISM,
    tenantTimeoutMs: cfg.MIGRATION_TENANT_TIMEOUT_MS,
    canaryPercent: cfg.MIGRATION_CANARY_PCT,
  };
}

export function opsActionConsumer(options: OpsActionJobOptions = {}) {
  return {
    topology: opsActionTopology,
    async handle(db: Kysely<TenancyDb>, env: Envelope): Promise<string> {
      const data = env.data as { action?: unknown; run_id?: unknown; operator?: unknown };
      if ((data.action !== 'reprocess' && data.action !== 'rollback') || typeof data.run_id !== 'string' || typeof data.operator !== 'string') return 'ignored';
      const deps = await (options.deps ?? depsFromConfig)(db, data.operator);
      try {
        const run: RunSummary = data.action === 'reprocess' ? await reprocessRun(deps, data.run_id) : await rollbackRun(deps, data.run_id);
        return `${data.action}:${run.run_id}:${run.status}`;
      } catch (e) {
        if (e instanceof AppError && e.code !== 'tenancy.migration_run_in_progress') return `refused:${e.code}`;
        throw e;
      }
    },
  };
}
