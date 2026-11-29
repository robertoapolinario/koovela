import type { Kysely, Transaction } from 'kysely';
import { createHash } from 'node:crypto';
import type { FlagConfig, FlagSnapshot } from '@koovela/platform-flags';
import { jsonOf, type BackofficeDb, type Environment } from '../db.ts';

/**
 * Estado das flags no `backoffice` (spec 004; data-model.md `backoffice_feature_flag.*`,
 * `backoffice_feature_flag_version.*`): a configuração vigente de cada ambiente é a da versão mais nova
 * daquele ambiente. `local` e `test` usam a regra de staging.
 */
export const ENVIRONMENTS: readonly Environment[] = ['staging', 'production'];
export const ruleEnvironment = (koovelaEnv: string): Environment => (koovelaEnv === 'production' ? 'production' : 'staging');

type Db = Kysely<BackofficeDb> | Transaction<BackofficeDb>;

export async function currentConfigs(db: Db, flagKey?: string): Promise<Map<string, Map<Environment, { version: number; config: FlagConfig }>>> {
  let q = db.selectFrom('backoffice_feature_flag_version').select(['flag_key', 'version', 'environment', 'config']).orderBy('version', 'asc');
  if (flagKey) q = q.where('flag_key', '=', flagKey);
  const rows = await q.execute();
  const out = new Map<string, Map<Environment, { version: number; config: FlagConfig }>>();
  for (const r of rows) {
    if (!out.has(r.flag_key)) out.set(r.flag_key, new Map());
    out.get(r.flag_key)?.set(r.environment, { version: r.version, config: jsonOf<FlagConfig>(r.config) });
  }
  return out;
}

/** Snapshot que serviços e gateway leem do Redis (`flags:snapshot:<env>`; research R10). */
export async function buildSnapshot(db: Db, koovelaEnv: string): Promise<FlagSnapshot> {
  const env = ruleEnvironment(koovelaEnv);
  const flags = await db.selectFrom('backoffice_feature_flag').selectAll().execute();
  const configs = await currentConfigs(db);
  const out: Record<string, FlagSnapshot['flags'][string]> = {};
  for (const f of flags) {
    const c = configs.get(f.flag_key)?.get(env)?.config ?? { default: Boolean(f.safe_value) };
    out[f.flag_key] = { type: f.type, safe_value: Boolean(f.safe_value), client: Boolean(f.client), state: f.state, config: c };
  }
  const version = createHash('sha256').update(JSON.stringify(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)))).digest('hex').slice(0, 16);
  return { version, environment: koovelaEnv, flags: out };
}

export interface SnapshotStore {
  write(snapshot: FlagSnapshot): Promise<void>;
}
