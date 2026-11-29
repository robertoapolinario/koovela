import type { Kysely, Transaction } from 'kysely';
import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { affectedTenants, type FlagConfig } from '@koovela/platform-flags';
import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Viewer } from '../audit/search.ts';
import { BACKOFFICE_EXCHANGE } from '../audit/verify.ts';
import { jsonOf, type BackofficeDb, type Environment } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { recordKillSwitch } from '../metrics.ts';
import { buildSnapshot, currentConfigs, type SnapshotStore } from './store.ts';
import { activeTenants } from './tenants.ts';

/**
 * Mudança e reversão de flag (spec 004, T052; REQ-FLG-007..010; data-model.md
 * `backoffice_feature_flag.version` (concorrência otimista), `backoffice_feature_flag_version.config` e
 * `backoffice_feature_flag_version.reverted_from`):
 *   - só o SRE (a matriz na borda e de novo aqui); justificativa obrigatória; o segundo fator recente é
 *     exigido pela borda (`feature_flag.change` é `sensitive`);
 *   - `If-Match` com a versão atual; versão desatualizada → 409 (REQ-FLG-010);
 *   - `dry_run`: só a prévia de quantos tenants a regra liga (REQ-FLG-008);
 *   - versões imutáveis; reverter cria uma versão nova com `reverted_from` (REQ-FLG-009);
 *   - registro na trilha com valor anterior e novo, evento `backoffice.feature_flag.{changed,reverted}.v1`
 *     (e `kill_switch_triggered` ao desligar um interruptor) e snapshot novo no Redis.
 */
export interface ChangeDeps {
  readonly db: Kysely<BackofficeDb>;
  readonly snapshots: SnapshotStore;
  readonly koovelaEnv: string;
  readonly now?: () => Date;
}

export interface ConfigInput {
  readonly default: boolean;
  readonly kill_switch_off?: boolean | undefined;
  readonly exclude?: readonly string[] | undefined;
  readonly include?: readonly string[] | undefined;
  readonly verticals?: readonly string[] | undefined;
  readonly percentage?: number | undefined;
  readonly reshuffle?: boolean | undefined;
}

export interface ChangeResult {
  readonly flag_key: string;
  readonly version: number;
  readonly affected_tenants: number;
  readonly dry_run: boolean;
}

function assertSre(v: Viewer) {
  if (v.profile !== 'sre') throw new AppError('authz.forbidden', 403);
}
function justified(j: string): string {
  const t = j.trim();
  if (t.length < 10 || t.length > 500) throw new AppError('flags.justification_required', 400);
  return t;
}

async function lockFlag(trx: Transaction<BackofficeDb>, key: string, ifMatch: number) {
  const f = await trx.selectFrom('backoffice_feature_flag').selectAll().where('flag_key', '=', key).forUpdate().executeTakeFirst();
  if (!f) throw new AppError('platform.not_found', 404);
  if (f.state === 'removed') throw new AppError('flags.removed', 409);
  if (Number(f.version) !== ifMatch) throw new AppError('flags.version_conflict', 409, { vars: { current: Number(f.version) } });
  return f;
}

async function persist(
  trx: Transaction<BackofficeDb>,
  deps: ChangeDeps,
  v: Viewer,
  e: { readonly key: string; readonly environment: Environment; readonly previous: FlagConfig | undefined; readonly next: FlagConfig; readonly justification: string; readonly revertedFrom: number | null; readonly fromVersion: number; readonly type: string; readonly affected: number },
): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const version = e.fromVersion + 1;
  await trx.insertInto('backoffice_feature_flag_version').values({ flag_key: e.key, version, environment: e.environment, config: JSON.stringify(e.next), author_id: uuidToBin(v.accountId), justification: e.justification, reverted_from: e.revertedFrom, created_at: now }).execute();
  await trx.updateTable('backoffice_feature_flag').set({ version, updated_at: now }).where('flag_key', '=', e.key).execute();
  await record(trx, DOMAIN, {
    category: 'management',
    action: 'feature_flag.change',
    result: 'allowed',
    actor: { id: v.accountId, profile: 'sre' },
    target: { type: 'feature_flag', id: e.key },
    justification: e.justification,
    ip: v.ip,
    requestId: v.requestId,
    correlationId: v.correlationId,
    details: { environment: e.environment, from_version: e.fromVersion, to_version: version, before: e.previous ?? null, after: e.next, ...(e.revertedFrom ? { reverted_from: e.revertedFrom } : {}) },
    occurredAt: now,
  });
  const data = { flag_key: e.key, environment: e.environment, version, previous_version: e.fromVersion, affected_tenants: e.affected };
  const base = { correlation_id: v.correlationId, actor: { type: 'user' as const, id: v.accountId }, tenant_id: null };
  await enqueue(trx, DOMAIN, BACKOFFICE_EXCHANGE, createEnvelope({ ...base, event_type: e.revertedFrom ? 'backoffice.feature_flag.reverted.v1' : 'backoffice.feature_flag.changed.v1', data }));
  if (e.type === 'kill_switch' && e.next.kill_switch_off && !e.previous?.kill_switch_off) {
    await enqueue(trx, DOMAIN, BACKOFFICE_EXCHANGE, createEnvelope({ ...base, event_type: 'backoffice.feature_flag.kill_switch_triggered.v1', data }));
    recordKillSwitch(e.key);
  }
  return version;
}

export async function changeFlag(deps: ChangeDeps, v: Viewer, input: { readonly flagKey: string; readonly ifMatch: number; readonly environment: Environment; readonly config: ConfigInput; readonly justification: string; readonly dryRun?: boolean | undefined }): Promise<ChangeResult> {
  assertSre(v);
  const justification = justified(input.justification);
  const c = input.config;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if ((c.percentage !== undefined && (!Number.isInteger(c.percentage) || c.percentage < 0 || c.percentage > 10_000)) || [...(c.include ?? []), ...(c.exclude ?? [])].some((t) => !uuid.test(t))) throw new AppError('flags.config_invalid', 400);
  const tenants = await activeTenants(deps.db);
  const out = await deps.db.transaction().execute(async (trx) => {
    const f = await lockFlag(trx, input.flagKey, input.ifMatch);
    const previous = (await currentConfigs(trx, input.flagKey)).get(input.flagKey)?.get(input.environment)?.config;
    const next: FlagConfig = {
      default: c.default,
      ...(c.kill_switch_off ? { kill_switch_off: true } : {}),
      ...(c.exclude?.length ? { exclude: [...c.exclude] } : {}),
      ...(c.include?.length ? { include: [...c.include] } : {}),
      ...(c.verticals?.length ? { verticals: [...c.verticals] } : {}),
      ...(c.percentage ? { percentage: c.percentage } : {}),
      salt: c.reshuffle || !previous?.salt ? newId() : previous.salt,
    };
    const affected = affectedTenants(input.flagKey as never, next, tenants);
    if (input.dryRun) return { flag_key: input.flagKey, version: Number(f.version), affected_tenants: affected, dry_run: true };
    const version = await persist(trx, deps, v, { key: input.flagKey, environment: input.environment, previous, next, justification, revertedFrom: null, fromVersion: Number(f.version), type: f.type, affected });
    return { flag_key: input.flagKey, version, affected_tenants: affected, dry_run: false };
  });
  if (!out.dry_run) await deps.snapshots.write(await buildSnapshot(deps.db, deps.koovelaEnv));
  return out;
}

export async function revertFlag(deps: ChangeDeps, v: Viewer, input: { readonly flagKey: string; readonly ifMatch: number; readonly toVersion: number; readonly justification: string }): Promise<ChangeResult> {
  assertSre(v);
  const justification = justified(input.justification);
  const tenants = await activeTenants(deps.db);
  const out = await deps.db.transaction().execute(async (trx) => {
    const f = await lockFlag(trx, input.flagKey, input.ifMatch);
    const target = await trx.selectFrom('backoffice_feature_flag_version').selectAll().where('flag_key', '=', input.flagKey).where('version', '=', input.toVersion).executeTakeFirst();
    if (!target) throw new AppError('platform.not_found', 404);
    const environment = target.environment;
    const previous = (await currentConfigs(trx, input.flagKey)).get(input.flagKey)?.get(environment)?.config;
    const next = jsonOf<FlagConfig>(target.config);
    const affected = affectedTenants(input.flagKey as never, next, tenants);
    const version = await persist(trx, deps, v, { key: input.flagKey, environment, previous, next, justification, revertedFrom: input.toVersion, fromVersion: Number(f.version), type: f.type, affected });
    return { flag_key: input.flagKey, version, affected_tenants: affected, dry_run: false };
  });
  await deps.snapshots.write(await buildSnapshot(deps.db, deps.koovelaEnv));
  return out;
}

/** Lista da G09: definição, estado, regras por ambiente, afetados, responsável e último uso (REQ-FLG-011). */
export async function listFlags(db: Kysely<BackofficeDb>): Promise<unknown[]> {
  const flags = await db.selectFrom('backoffice_feature_flag').selectAll().orderBy('flag_key').execute();
  const configs = await currentConfigs(db);
  const tenants = await activeTenants(db);
  return flags.map((f) => ({
    flag_key: f.flag_key,
    type: f.type,
    description: f.description,
    owner: f.owner,
    safe_value: Boolean(f.safe_value),
    remove_by: f.remove_by ? new Date(f.remove_by).toISOString().slice(0, 10) : null,
    state: f.state,
    version: Number(f.version),
    last_evaluated_at: f.last_evaluated_at ? new Date(f.last_evaluated_at).toISOString() : null,
    client: Boolean(f.client),
    environments: Object.fromEntries(
      [...(configs.get(f.flag_key) ?? new Map())].map(([env, c]) => {
        const { salt: _salt, ...config } = c.config;
        return [env, { config, affected_tenants: affectedTenants(f.flag_key as never, c.config, tenants) }];
      }),
    ),
  }));
}

export async function listVersions(db: Kysely<BackofficeDb>, key: string): Promise<unknown[]> {
  const rows = await db.selectFrom('backoffice_feature_flag_version').selectAll().where('flag_key', '=', key).orderBy('version', 'desc').execute();
  if (rows.length === 0) throw new AppError('platform.not_found', 404);
  return rows.map((r) => {
    const { salt: _salt, ...config } = jsonOf<FlagConfig>(r.config);
    return { version: r.version, environment: r.environment, config, author_id: binToUuid(r.author_id), justification: r.justification, created_at: new Date(r.created_at).toISOString(), reverted_from: r.reverted_from };
  });
}
