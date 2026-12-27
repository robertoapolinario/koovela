import { createLogger } from '@koovela/platform-logger';
import type { DomainJob } from '@koovela/platform-runtime';
import { listTenantIds } from '../tenant-db.ts';
import { isMissingSchema } from './events.ts';

const log = createLogger({ service: 'engagement', level: 'info' });

/** Um passo por tenant; o erro de um não para os outros. */
export function perTenantJob(name: string, everyMs: number, step: (tenantId: string) => Promise<number>): DomainJob {
  return {
    name,
    everyMs,
    run: async (db) => {
      let total = 0;
      for (const tenantId of await listTenantIds(db)) {
        try {
          total += await step(tenantId);
        } catch (err) {
          if (!isMissingSchema(err)) log.warn({ err, tenant_id: tenantId, job: name }, 'tarefa de avaliações falhou no tenant');
        }
      }
      return total;
    },
  };
}
