import { readAuditOutbox, type AuditCoverage, type AuditHarness } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { startBackoffice, type BackofficeEnv } from './__tests__/backoffice-env.ts';
import { grantDpoAccess } from './audit/dpo.ts';
import { changeFlag } from './flags/change.ts';
import { syncDefinitions } from './flags/sync.ts';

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
  scenarios: {
    async 'audit.dpo_temporary_access'(h) {
      await grantDpoAccess(h.env.db, { accountId: newId(), profile: 'sre', ip: '203.0.113.30', requestId: newId(), correlationId: newId() }, { accountId: newId(), hours: 4, justification: 'Pedido de titular: levantar os acessos' });
    },
    async 'feature_flag.change'(h) {
      const snapshots = { write: async () => undefined };
      await syncDefinitions(h.env.db, snapshots, 'production');
      const f = await h.env.db.selectFrom('backoffice_feature_flag').select('version').where('flag_key', '=', 'platform.example_banner').executeTakeFirstOrThrow();
      await changeFlag({ db: h.env.db, snapshots, koovelaEnv: 'production' }, { accountId: newId(), profile: 'sre', ip: '203.0.113.31', requestId: newId(), correlationId: newId() }, { flagKey: 'platform.example_banner', ifMatch: Number(f.version), environment: 'production', config: { default: true }, justification: 'Liberado para todos depois do piloto' });
    },
  },
};
