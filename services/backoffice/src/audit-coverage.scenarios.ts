import { readAuditOutbox, type AuditCoverage, type AuditHarness } from '@koovela/platform-audit';
import { startBackoffice, type BackofficeEnv } from './__tests__/backoffice-env.ts';

/**
 * Cenários do teste gerado de cobertura de auditoria do `backoffice` (spec 004, T013): mudança de
 * flag (US5) e acesso temporário do DPO (US3).
 */
export interface Harness extends AuditHarness {
  readonly env: BackofficeEnv;
}

export const auditCoverage: AuditCoverage<Harness> = {
  async setup() {
    const env = await startBackoffice();
    return { env, auditRecords: () => readAuditOutbox(env.db, 'backoffice'), stop: () => env.stop() };
  },
  scenarios: {},
};
