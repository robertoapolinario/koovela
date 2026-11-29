import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { loadDomainMigrations, verifyChecksums, MigrationError } from '../migration.ts';
import { checkMigration } from '../check.ts';

// T010 — forma da migração (REQ-TEN-031), fase, checksum e prefixo de tabela (research R2; REQ-TEN-003).
// Dentro do pacote, para as migrações de teste resolverem `kysely` como as reais.
const HERE = fileURLToPath(new URL('.', import.meta.url));
const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

function servicesWith(domain: string, files: Record<string, string>): string {
  const root = mkdtempSync(join(HERE, '.fixtures-'));
  roots.push(root);
  const dir = join(root, domain, 'migrations');
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return root;
}

const ok = (table: string) => `
export const phase = 'expand';
export async function up(db) { await db.schema.createTable('${table}').addColumn('id', 'integer').execute(); }
export async function down(db) { await db.schema.dropTable('${table}').execute(); }
`;

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    return e instanceof MigrationError ? e.code : String(e);
  }
}

describe('forma da migração', () => {
  it('carrega domínio, versão, fase, espaço e checksum', async () => {
    const root = servicesWith('catalog', { '0001_service.ts': ok('catalog_service') });
    const [m] = await loadDomainMigrations(root, 'catalog');
    expect(m).toMatchObject({ domain: 'catalog', version: 1, name: '0001_service', phase: 'expand', space: 'tenant' });
    expect(m?.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it('migração sem down é rejeitada', async () => {
    const root = servicesWith('catalog', { '0001_x.ts': "export const phase = 'expand'; export async function up() {}" });
    expect(await codeOf(loadDomainMigrations(root, 'catalog'))).toBe('migration_missing_down');
  });

  it('fase fora de expand/migrate/contract é rejeitada', async () => {
    const root = servicesWith('catalog', { '0001_x.ts': "export const phase = 'alter'; export async function up() {} export async function down() {}" });
    expect(await codeOf(loadDomainMigrations(root, 'catalog'))).toBe('migration_invalid_phase');
    const sem = servicesWith('catalog', { '0001_x.ts': 'export async function up() {} export async function down() {}' });
    expect(await codeOf(loadDomainMigrations(sem, 'catalog'))).toBe('migration_invalid_phase');
  });

  it('versão repetida é rejeitada', async () => {
    const root = servicesWith('catalog', { '0001_a.ts': ok('catalog_a'), '0001_b.ts': ok('catalog_b') });
    expect(await codeOf(loadDomainMigrations(root, 'catalog'))).toBe('migration_duplicate_version');
  });

  it('checksum alterado depois de aplicada é detectado', async () => {
    const root = servicesWith('catalog', { '0001_service.ts': ok('catalog_service') });
    const loaded = await loadDomainMigrations(root, 'catalog');
    const applied = [{ domain: 'catalog', version: 1, checksum: 'f'.repeat(64) }];
    expect(() => verifyChecksums(applied, loaded)).toThrow(expect.objectContaining({ code: 'migration_checksum_mismatch' }));
    expect(() => verifyChecksums([{ domain: 'catalog', version: 1, checksum: loaded[0]?.checksum as string }], loaded)).not.toThrow();
  });

  it('SQL de um domínio que toca tabela de outro prefixo é rejeitado', async () => {
    const root = servicesWith('catalog', {
      '0001_x.ts': `
export const phase = 'migrate';
export async function up(db) { await db.updateTable('scheduling_appointment').set({ x: 1 }).limit(500).execute(); }
export async function down() {}
`,
    });
    const [m] = await loadDomainMigrations(root, 'catalog');
    const v = await checkMigration(m!);
    expect(v.map((x) => x.code)).toContain('foreign_table');
    expect(v.find((x) => x.code === 'foreign_table')?.table).toBe('scheduling_appointment');
  });

  it('nome de schema escrito na migração é rejeitado (o executor é quem escolhe o schema)', async () => {
    const root = servicesWith('catalog', {
      '0001_x.ts': `
import { sql } from 'kysely';
export const phase = 'expand';
export async function up(db) { await sql\`CREATE TABLE koovela_platform.catalog_x (id INT)\`.execute(db); }
export async function down(db) { await db.schema.dropTable('catalog_x').execute(); }
`,
    });
    const [m] = await loadDomainMigrations(root, 'catalog');
    expect((await checkMigration(m!)).map((x) => x.code)).toContain('qualified_name');
  });

  it('a migração correta passa em todas as verificações', async () => {
    const root = servicesWith('catalog', { '0001_service.ts': ok('catalog_service') });
    const [m] = await loadDomainMigrations(root, 'catalog');
    expect(await checkMigration(m!)).toEqual([]);
  });
});
