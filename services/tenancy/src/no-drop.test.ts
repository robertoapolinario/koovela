import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { captureSql, loadAllMigrations } from '@koovela/migrations';

/**
 * T029 — nenhum comando apaga um schema de tenant (REQ-TEN-013, REQ-TEN-031, SC-007).
 * - `DROP DATABASE`/`DROP SCHEMA` só em restore/cleanup.ts (cópias `r_`/`o_`) e lifecycle/purge.ts.
 * - `DROP TABLE` só no `down` de uma migração `expand` que criou a mesma tabela, ou numa `contract`.
 * Testes rodam em contêiner descartável e ficam fora da varredura.
 */
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DROP_DATABASE_ALLOWED = ['services/tenancy/src/restore/cleanup.ts', 'services/tenancy/src/lifecycle/purge.ts'];
// Código que monta `DROP TABLE` só para o `down` de migração; o uso real é conferido nas migrações.
// A guarda de DDL só reconhece o comando no SQL capturado; não executa nada.
const DROP_TABLE_HELPERS = ['packages/platform/outbox/src/outbox.ts', 'infra/migrations/src/ddl-guard.ts'];

const DROP_DB = /\bDROP\s+(?:DATABASE|SCHEMA)\b|\.dropSchema\(/i;
const DROP_TABLE = /\bDROP\s+TABLE\b|\.dropTable\(/i;
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1').replace(/^\s*#[^\n]*/gm, '');

function sourceFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.ts', '*.js', '*.mjs', '*.sql', '*.sh'], { cwd: ROOT, encoding: 'utf8' });
  return out
    .split('\n')
    .filter(Boolean)
    .filter((f) => !/(^|\/)node_modules\/|\.test\.ts$|__tests__\/|\/e2e\/|(^|\/)\.fixtures-|^specs\/|^bkp\//.test(f));
}

const tableOf = (s: string) => /^drop table (?:if exists )?`?(?:[\w$]+`?\.`?)?([\w$]+)`?/i.exec(s.trim())?.[1];
const createdOf = (s: string) => /^create table (?:if not exists )?`?(?:[\w$]+`?\.`?)?([\w$]+)`?/i.exec(s.trim())?.[1];

describe('nenhum DROP de schema de tenant (T029)', () => {
  const files = sourceFiles();
  const isMigration = (f: string) => /^services\/[^/]+\/migrations\/\d{4}_[a-z0-9_]+\.ts$/.test(f);

  it('DROP DATABASE/SCHEMA só na limpeza das cópias e no purge', () => {
    const offenders = files.filter((f) => !DROP_DATABASE_ALLOWED.includes(f) && DROP_DB.test(stripComments(readFileSync(ROOT + f, 'utf8'))));
    expect(offenders).toEqual([]);
  });

  it('DROP TABLE fora de migração só nos utilitários de down', () => {
    const offenders = files.filter((f) => !isMigration(f) && !DROP_TABLE_HELPERS.includes(f) && DROP_TABLE.test(stripComments(readFileSync(ROOT + f, 'utf8'))));
    expect(offenders).toEqual([]);
  });

  it('a limpeza e o purge, quando existirem, só apagam r_*, o_* ou o tenant do purge', () => {
    for (const f of DROP_DATABASE_ALLOWED) {
      if (!files.includes(f)) continue;
      const src = stripComments(readFileSync(ROOT + f, 'utf8'));
      // nenhum nome de schema escrito à mão no DROP: vem de função que valida o prefixo
      expect(/DROP\s+(?:DATABASE|SCHEMA)\s+(?:IF\s+EXISTS\s+)?[`'"]?t_/i.test(src), f).toBe(false);
    }
  });

  it('nas migrações, DROP TABLE só no down de expand sobre tabela criada no up, ou em contract', async () => {
    const problems: string[] = [];
    for (const m of await loadAllMigrations(`${ROOT}services/`)) {
      const up = await captureSql(m.up);
      const down = await captureSql(m.down);
      const created = new Set(up.map(createdOf).filter(Boolean));
      for (const s of [...up, ...down]) if (DROP_DB.test(s)) problems.push(`${m.domain}/${m.name}: ${s}`);
      if (m.phase === 'contract') continue;
      for (const s of up) if (tableOf(s)) problems.push(`${m.domain}/${m.name} (up de ${m.phase}): ${s}`);
      for (const s of down) {
        const t = tableOf(s);
        if (!t) continue;
        if (m.phase !== 'expand' || !created.has(t)) problems.push(`${m.domain}/${m.name} (down de ${m.phase}): ${s}`);
      }
    }
    expect(problems).toEqual([]);
    // Importa todas as migrações de todos os domínios: sob a carga do turbo passa dos 10 s padrão.
  }, 30_000);

  it('o próprio teste reconhece os comandos', () => {
    expect(DROP_DB.test('DROP DATABASE `t_0190`')).toBe(true);
    expect(DROP_DB.test('drop schema x')).toBe(true);
    expect(DROP_TABLE.test('await db.schema.dropTable("x")')).toBe(true);
    expect(tableOf('drop table if exists `catalog_x`')).toBe('catalog_x');
    expect(createdOf('create table `catalog_x` (`id` int)')).toBe('catalog_x');
  });
});
