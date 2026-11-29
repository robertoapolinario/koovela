import type { Kysely } from 'kysely';
import { DEFINITIONS, type FlagConfig } from '@koovela/platform-flags';
import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import type { BackofficeDb } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { BACKOFFICE_EXCHANGE } from '../audit/verify.ts';
import { buildSnapshot, ENVIRONMENTS, type SnapshotStore } from './store.ts';

/**
 * Sincronização da definição no deploy (spec 004, T035; research R9; data-model.md
 * `backoffice_feature_flag.state`): a definição do repositório (`flags.yaml`, embutida no build) manda.
 *   - chave nova entra **desligada**: `release` com `default: false`; `kill_switch` e `ops` com o
 *     `safe_value` (desligar um interruptor novo pararia a funcionalidade que ele protege);
 *   - chave que saiu do código vira `removed` (não volta; recria-se com outro nome);
 *   - descrição, responsável, tipo, valor seguro, `client` e data de remoção são copiados da definição.
 * Depois publica o snapshot no Redis. Idempotente: roda em todo início do `core`.
 */
export const SYSTEM_AUTHOR = '00000000-0000-5000-8000-000000000004';

export async function syncDefinitions(db: Kysely<BackofficeDb>, snapshots: SnapshotStore, koovelaEnv: string, now = new Date()): Promise<{ added: string[]; removed: string[] }> {
  const added: string[] = [];
  const removed: string[] = [];
  await db.transaction().execute(async (trx) => {
    const existing = new Map((await trx.selectFrom('backoffice_feature_flag').select(['flag_key', 'state']).forUpdate().execute()).map((r) => [r.flag_key, r.state]));
    for (const [key, def] of Object.entries(DEFINITIONS)) {
      const fields = { type: def.type, description: def.description, owner: def.owner, safe_value: def.safe_value, client: def.client, remove_by: def.remove_by ?? null, updated_at: now };
      if (!existing.has(key)) {
        await trx.insertInto('backoffice_feature_flag').values({ flag_key: key, ...fields, state: 'active', version: ENVIRONMENTS.length, last_evaluated_at: null }).execute();
        const config: FlagConfig = { default: def.type === 'release' ? false : def.safe_value, salt: newId() };
        let version = 1;
        for (const environment of ENVIRONMENTS) {
          await trx.insertInto('backoffice_feature_flag_version').values({ flag_key: key, version: version++, environment, config: JSON.stringify(config), author_id: Buffer.from(SYSTEM_AUTHOR.replace(/-/g, ''), 'hex'), justification: 'Flag nova sincronizada da definição do repositório', reverted_from: null }).execute();
        }
        added.push(key);
        await enqueue(trx, DOMAIN, BACKOFFICE_EXCHANGE, createEnvelope({ event_type: 'backoffice.feature_flag.created.v1', data: { flag_key: key, environment: 'production', version: ENVIRONMENTS.length, previous_version: null, affected_tenants: 0 }, correlation_id: newId(), actor: { type: 'system', id: DOMAIN }, tenant_id: null }));
      } else if (existing.get(key) !== 'removed') {
        await trx.updateTable('backoffice_feature_flag').set(fields).where('flag_key', '=', key).execute();
      }
    }
    for (const [key, state] of existing) {
      if (key in DEFINITIONS || state === 'removed') continue;
      await trx.updateTable('backoffice_feature_flag').set({ state: 'removed', updated_at: now }).where('flag_key', '=', key).execute();
      removed.push(key);
      await enqueue(trx, DOMAIN, BACKOFFICE_EXCHANGE, createEnvelope({ event_type: 'backoffice.feature_flag.removed.v1', data: { flag_key: key, environment: 'production', version: 0, previous_version: null, affected_tenants: 0 }, correlation_id: newId(), actor: { type: 'system', id: DOMAIN }, tenant_id: null }));
    }
  });
  await snapshots.write(await buildSnapshot(db, koovelaEnv));
  return { added, removed };
}
