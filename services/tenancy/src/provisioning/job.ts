import type { Kysely } from 'kysely';
import { BASELINES, type Baseline, type DbAccess } from '@koovela/migrations';
import { loadKeys } from '@koovela/platform-config';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { TenancyDb } from '../db.ts';
import { TENANCY_EXCHANGE } from '../lifecycle/state-machine.ts';
import { recordProvisioning } from '../metrics.ts';
import { InjectedFailure, openRequestOf, provisionWithRetry, type ProvisionDeps } from './provision.ts';

/**
 * Job de provisionamento no `workers` (spec 002, T033): consome `provisioning_requested` e executa o
 * pedido com a credencial do executor. O resultado sai pelo outbox como `provisioned` ou
 * `provisioning_failed` (tenancy-events.asyncapi.yaml, `tenancy.tenant.lifecycle`).
 */
export const provisioningTopology: Topology = {
  exchange: TENANCY_EXCHANGE,
  queue: 'tenancy.provisioning',
  bindings: ['tenancy.tenant.provisioning_requested.v1'],
  dlq: 'tenancy.provisioning.dlq',
};

export interface ProvisioningJobOptions {
  readonly migrator?: DbAccess;
  readonly baselines?: readonly Baseline[];
  readonly allowFaultInjection?: boolean;
  readonly backoffMs?: number;
}

export function migratorFromConfig(): DbAccess {
  const k = loadKeys(['MYSQL_HOST', 'MYSQL_PORT', 'MYSQL_MIGRATOR_USER', 'MYSQL_MIGRATOR_PASSWORD']);
  const user = k.MYSQL_MIGRATOR_USER ?? 'koovela_migrator';
  if (!k.MYSQL_MIGRATOR_PASSWORD) throw new Error('provisionamento exige MYSQL_MIGRATOR_USER e MYSQL_MIGRATOR_PASSWORD no workers');
  return { host: k.MYSQL_HOST, port: k.MYSQL_PORT, user, password: k.MYSQL_MIGRATOR_PASSWORD };
}

const faultInjectionAllowed = () => ['local', 'test'].includes(String(loadKeys(['KOOVELA_ENV']).KOOVELA_ENV));

export function provisioningConsumer(options: ProvisioningJobOptions = {}) {
  return {
    topology: provisioningTopology,
    async handle(db: Kysely<TenancyDb>, env: Envelope): Promise<string> {
      const data = env.data as { request_id?: unknown; inject_failures?: unknown };
      const tenantId = env.tenant_id;
      if (!tenantId) return 'ignored';
      const requestId = typeof data.request_id === 'string' ? data.request_id : await openRequestOf(db, tenantId);
      if (!requestId) return 'done';
      const inject = Number(data.inject_failures ?? 0);
      const allow = options.allowFaultInjection ?? faultInjectionAllowed();
      const deps: ProvisionDeps = {
        db,
        migrator: options.migrator ?? migratorFromConfig(),
        baselines: options.baselines ?? BASELINES,
        onFinished: recordProvisioning,
        ...(options.backoffMs === undefined ? {} : { backoffMs: options.backoffMs }),
        ...(allow && inject > 0
          ? {
              fault: (step, attempt) => {
                if (step === 'grants' && attempt <= inject) throw new InjectedFailure(`falha injetada ${attempt}/${inject}`);
              },
            }
          : {}),
      };
      return provisionWithRetry(deps, requestId);
    },
  };
}
