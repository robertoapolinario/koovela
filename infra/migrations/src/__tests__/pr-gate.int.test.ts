import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { applyPending, db, ensureSchema, loadAllMigrations, loadDomainMigrations, revertMigrations, structureOf, tenantMigrationsOf, type DbAccess, type LoadedMigration } from '../index.ts';

/**
 * Portão de merge das migrações (spec 002, T048; REQ-TEN-039; CONST VIII item 5). Para cada
 * migração de schema de tenant nova no PR, em 3 schemas de tenant sintéticos:
 *   aplica (up) → confere a estrutura → reverte (down) → confere que voltou exatamente ao que era →
 *   reaplica. Uma `contract` não volta: o `down` tem que ser recusado (REQ-TEN-036).
 * No fim, repetir a aplicação não aplica nada (idempotente).
 *
 * "Nova" = arquivo acrescentado desde `MIGRATION_GATE_BASE` (o job `migration-gate` do pr.yml passa
 * `origin/<base>`). Sem a variável, o portão roda sobre todas as migrações. O domínio de teste
 * `catalog` roda sempre, como controle de que o portão funciona.
 */
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SERVICES = `${ROOT}services/`;
const FIXTURES = `${ROOT}services/tenancy/src/__tests__/fixtures/`;
/** Três schemas `t_<hex32>` sintéticos por domínio (o índice do domínio entra no nome). */
const schemasFor = (k: number) => [1, 2, 3].map((i) => `t_0190f0a12b3c7d4e8f506a7b8c9d${k.toString(16).padStart(2, '0')}${i.toString(16).padStart(2, '0')}`);

let mysql: StartedMySqlContainer;
let access: DbAccess;
let admin: Kysely<unknown>;

beforeAll(async () => {
  mysql = await startMysql();
  access = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  admin = db(access);
});
afterAll(async () => {
  await admin?.destroy();
  await mysql?.stop();
});

function addedFiles(): Set<string> | undefined {
  const base = process.env.MIGRATION_GATE_BASE;
  if (!base) return undefined;
  const out = execFileSync('git', ['diff', '--name-only', '--diff-filter=A', `${base}...HEAD`, '--', 'services'], { cwd: ROOT, encoding: 'utf8' });
  return new Set(out.split('\n').filter((f) => /\/migrations\/\d{4}_[a-z0-9_]+\.ts$/.test(f)).map((f) => resolve(ROOT, f)));
}

/** Roda o portão num domínio; devolve as migrações verificadas. */
async function gate(domain: string, migrations: readonly LoadedMigration[], isNew: (m: LoadedMigration) => boolean, k: number): Promise<string[]> {
  const ms = [...migrations].sort((a, b) => a.version - b.version);
  const first = ms.findIndex(isNew);
  if (first < 0) return [];
  const schemas = schemasFor(k);
  for (const s of schemas) {
    await ensureSchema(admin, s);
    await applyPending(access, s, ms.slice(0, first));
  }
  const checked: string[] = [];
  for (let i = first; i < ms.length; i++) {
    const m = ms[i] as LoadedMigration;
    for (const s of schemas) {
      const before = await structureOf(admin, s);
      expect((await applyPending(access, s, ms.slice(0, i + 1))).map((x) => x.name), `${domain}/${m.name} up em ${s}`).toEqual([m.name]);
      const after = await structureOf(admin, s);
      if (m.phase === 'contract') {
        await expect(revertMigrations(access, s, [m], ms), `${domain}/${m.name}: down de contract tem que ser recusado`).rejects.toMatchObject({ code: 'migration_contract_rollback_forbidden' });
        continue;
      }
      expect((await revertMigrations(access, s, [m], ms)).map((x) => x.name), `${domain}/${m.name} down em ${s}`).toEqual([m.name]);
      expect(await structureOf(admin, s), `${domain}/${m.name}: o down não desfaz o up em ${s}`).toEqual(before);
      await applyPending(access, s, ms.slice(0, i + 1));
      expect(await structureOf(admin, s), `${domain}/${m.name}: reaplicar dá outra estrutura em ${s}`).toEqual(after);
    }
    checked.push(`${domain}/${m.name}`);
  }
  for (const s of schemas) expect(await applyPending(access, s, ms), `${domain}: repetir aplica de novo em ${s}`).toEqual([]);
  return checked;
}

describe('portão de migração do PR (3 schemas de tenant sintéticos)', () => {
  it('toda migração nova aplica, reverte e reaplica', async () => {
    const added = addedFiles();
    const byDomain = new Map<string, LoadedMigration[]>();
    for (const m of tenantMigrationsOf(await loadAllMigrations(SERVICES))) byDomain.set(m.domain, [...(byDomain.get(m.domain) ?? []), m]);
    const checked: string[] = [];
    let k = 1;
    for (const [domain, ms] of byDomain) checked.push(...(await gate(domain, ms, (m) => !added || added.has(m.file), k++)));
    console.log(checked.length > 0 ? `migrações verificadas: ${checked.join(', ')}` : 'nenhuma migração de schema de tenant nova');
  });

  it('controle: o portão verifica o domínio de teste catalog', async () => {
    const catalog = tenantMigrationsOf(await loadDomainMigrations(FIXTURES, 'catalog'));
    expect(await gate('catalog', catalog, () => true, 0)).toEqual(['catalog/0001_catalog', 'catalog/0002_note']);
  });
});
