import { metrics } from '@opentelemetry/api';
import { sql, type Kysely } from 'kysely';
import { applyPending, applyTableGrants, db as migratorDb, ensureSchema, ownerOf, roleFor, structureOf, type DbAccess, type LoadedMigration } from '@koovela/migrations';
import { binToUuid } from '@koovela/platform-tenancy';
import type { TenancyDb } from '../db.ts';
import { TARGET_STATES } from '../migration-runs/orchestrator.ts';
import { versionsIn } from '../migration-runs/tenant-result.ts';

/**
 * Verificação diária dos schemas de tenant (spec 002, T081; REQ-TEN-054), no `workers`. Para cada
 * tenant do alvo das migrações:
 *   - versão: `t_x._migrations` (fonte da verdade) × `tenant_domain_version` → corrige o registro;
 *   - estrutura: as tabelas de cada domínio × a estrutura da versão registrada, montada num schema de
 *     referência por domínio e versão (`koovela_verify_<domínio>_v<n>`, reaproveitado entre rodadas)
 *     → registra (não há correção automática de estrutura: o SRE decide);
 *   - permissões: `information_schema.TABLE_PRIVILEGES` × os grants esperados (só o role do dono do
 *     prefixo; só `INSERT`/`SELECT` nas append-only) → revoga o que sobra e concede o que falta.
 * Cada desvio vai para o log estruturado (sem dado de linha) e para a métrica
 * `tenancy_verify_drifts{kind}` da última rodada (alerta e painel).
 */
export type DriftKind = 'version' | 'structure' | 'grant';

export interface Drift {
  readonly tenantId: string;
  readonly kind: DriftKind;
  readonly detail: string;
  readonly fixed: boolean;
}

export interface VerifyDeps {
  readonly db: Kysely<TenancyDb>;
  readonly migrator: DbAccess;
  /** Migrações de schema de tenant do código em uso. */
  readonly migrations: readonly LoadedMigration[];
  readonly log?: (d: Drift) => void;
}

const PRIVS_FULL = ['DELETE', 'INSERT', 'SELECT', 'UPDATE'];
const PRIVS_APPEND = ['INSERT', 'SELECT'];

let lastRun: Record<DriftKind, number> = { version: 0, structure: 0, grant: 0 };
let gaugeRegistered = false;
function registerGauge(): void {
  if (gaugeRegistered) return;
  gaugeRegistered = true;
  const g = metrics.getMeter('koovela-tenancy').createObservableGauge('tenancy.verify.drifts', { description: 'Desvios encontrados na última verificação diária, por tipo (REQ-TEN-054)' });
  g.addCallback((r) => {
    for (const [kind, n] of Object.entries(lastRun)) r.observe(n, { kind });
  });
}

export async function verifyTenants(deps: VerifyDeps): Promise<Drift[]> {
  registerGauge();
  const domains = [...new Set(deps.migrations.map((m) => m.domain))];
  const appendOnly = new Set(deps.migrations.flatMap((m) => m.appendOnly));
  const tenants = await deps.db.selectFrom('tenancy_tenant').select(['tenant_id', 'schema_name']).where('state', 'in', [...TARGET_STATES]).orderBy('tenant_id').execute();
  const admin = migratorDb(deps.migrator);
  const reference = new Map<string, Record<string, string>>();
  const drifts: Drift[] = [];
  const add = (d: Drift) => {
    drifts.push(d);
    deps.log?.(d);
  };
  try {
    for (const t of tenants) {
      const tenantId = binToUuid(t.tenant_id);
      const schema = t.schema_name;

      // 1. versão
      const actual = await versionsIn(deps.migrator, schema);
      const registered = await deps.db.selectFrom('tenancy_tenant_domain_version').select(['domain', 'version', 'phase']).where('tenant_id', '=', t.tenant_id).execute();
      for (const d of new Set([...Object.keys(actual), ...registered.map((r) => r.domain)])) {
        const a = actual[d];
        const r = registered.find((x) => x.domain === d);
        if (Number(r?.version ?? 0) === (a?.version ?? 0)) continue;
        if (a) {
          await deps.db
            .insertInto('tenancy_tenant_domain_version')
            .values({ tenant_id: t.tenant_id, domain: d, version: a.version, phase: a.phase, applied_at: new Date() })
            .onDuplicateKeyUpdate({ version: a.version, phase: a.phase })
            .execute();
        } else {
          await deps.db.deleteFrom('tenancy_tenant_domain_version').where('tenant_id', '=', t.tenant_id).where('domain', '=', d).execute();
        }
        add({ tenantId, kind: 'version', detail: `${d}: registro v${r?.version ?? 0}, schema v${a?.version ?? 0}`, fixed: true });
      }

      // 2. estrutura, por domínio, contra a referência da mesma versão
      const live = await structureOf(admin, schema);
      for (const d of domains) {
        const v = actual[d]?.version ?? 0;
        if (v === 0) continue;
        const key = `${d}:${v}`;
        if (!reference.has(key)) {
          const ref = `koovela_verify_${d}_v${v}`;
          await ensureSchema(admin, ref);
          await applyPending(deps.migrator, ref, deps.migrations.filter((m) => m.domain === d && m.version <= v));
          reference.set(key, await structureOf(admin, ref));
        }
        const expected = reference.get(key) as Record<string, string>;
        const mine = (tables: Record<string, string>) => Object.keys(tables).filter((n) => ownerOf(n, domains) === d).sort();
        const names = [...new Set([...mine(expected), ...mine(live)])];
        const diff = names.filter((n) => expected[n] !== live[n]);
        if (diff.length > 0) add({ tenantId, kind: 'structure', detail: `${d} v${v}: ${diff.join(', ')}`, fixed: false });
      }

      // 3. permissões (`koovela_migrator` com SELECT em `mysql.tables_priv` enxerga todos os roles; fallback para TABLE_PRIVILEGES)
      let privRows: { grantee: string; table: string; priv: string }[];
      try {
        const mtp = await sql<{ user: string; host: string; table: string; privs: string }>`
          SELECT User AS user, Host AS host, Table_name AS \`table\`, Table_priv AS privs FROM mysql.tables_priv WHERE Db = ${schema}`.execute(admin);
        privRows = mtp.rows.flatMap((r) =>
          String(r.privs)
            .split(',')
            .map((p) => p.trim().toUpperCase())
            .filter(Boolean)
            .map((priv) => ({ grantee: `'${r.user}'@'${r.host}'`, table: r.table, priv })),
        );
      } catch {
        const privs = await sql<{ grantee: string; table: string; priv: string }>`
          SELECT GRANTEE AS grantee, TABLE_NAME AS \`table\`, PRIVILEGE_TYPE AS priv FROM information_schema.TABLE_PRIVILEGES WHERE TABLE_SCHEMA = ${schema}`.execute(admin);
        privRows = privs.rows;
      }
      let missing = false;
      for (const table of Object.keys(live)) {
        const owner = ownerOf(table, domains);
        if (!owner) continue;
        const role = `'${roleFor(owner)}'@'%'`;
        const want = appendOnly.has(table) ? PRIVS_APPEND : PRIVS_FULL;
        const rows = privRows.filter((p) => p.table === table);
        const have = rows.filter((p) => p.grantee === role).map((p) => p.priv).sort();
        const extra = rows.filter((p) => p.grantee !== role || !want.includes(p.priv));
        for (const e of extra) {
          await sql.raw(`REVOKE ${e.priv} ON \`${schema}\`.\`${table}\` FROM ${e.grantee}`).execute(admin);
          add({ tenantId, kind: 'grant', detail: `${table}: ${e.priv} sobrando para ${e.grantee}`, fixed: true });
        }
        const lacking = want.filter((p) => !have.includes(p));
        if (lacking.length > 0) {
          missing = true;
          add({ tenantId, kind: 'grant', detail: `${table}: faltava ${lacking.join(', ')} para ${role}`, fixed: true });
        }
      }
      if (missing) await applyTableGrants(admin, schema, { domains, appendOnly });
    }
  } finally {
    await admin.destroy();
  }
  lastRun = { version: 0, structure: 0, grant: 0 };
  for (const d of drifts) lastRun[d.kind]++;
  return drifts;
}

