#!/usr/bin/env node
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { domainDbCredentials, loadKeys } from '@koovela/platform-config';
import { GLOBAL_SPACES } from '@koovela/platform-tenancy';
import { globalMigrationsOf, migrateGlobals } from './globals.ts';
import { ensureDomainUser } from './grants.ts';
import { loadAllMigrations } from './migration.ts';
import { db, migrateTarget, provisionDomain, targetsFor } from './runner.ts';

/**
 * Tarefa `migrate` do ambiente local (infra/compose/dev.yml): credencial de cada domínio de
 * KOOVELA_DOMAINS, o executor antigo da 001 para os schemas de um domínio só (`koovela_<domínio>`) e
 * o executor único da 002 para os espaços globais (`migrateGlobals`, T065). Os schemas de tenant
 * são do `pnpm koovela migrate` (orquestrador do tenancy).
 */
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const servicesDir = `${repoRoot}services/`;
const direction = process.argv[2] === 'down' ? 'down' : 'up';
const cfg = loadKeys(['MYSQL_HOST', 'MYSQL_PORT', 'KOOVELA_DOMAINS', 'MYSQL_MIGRATOR_USER', 'MYSQL_MIGRATOR_PASSWORD']);
const access = { host: cfg.MYSQL_HOST, port: cfg.MYSQL_PORT, user: cfg.MYSQL_MIGRATOR_USER ?? 'root', password: cfg.MYSQL_MIGRATOR_PASSWORD ?? '' };

const all = await loadAllMigrations(servicesDir);
const globalDomains = new Set(globalMigrationsOf(all).map((m) => m.domain));
const isGlobal = (schema: string) => (GLOBAL_SPACES as readonly string[]).includes(schema);

const admin = db(access);
let failed = false;
try {
  for (const target of targetsFor(repoRoot, cfg.KOOVELA_DOMAINS)) {
    const cred = domainDbCredentials(target.domain);
    // Domínio que só vive em espaço global (ex.: tenancy → koovela_platform): só a credencial.
    if (globalDomains.has(target.domain) && !isGlobal(target.schema)) {
      await ensureDomainUser(admin, target.domain, cred.user, cred.password);
      console.log(`[${target.domain}] credencial (tabelas em espaço global)`);
      continue;
    }
    await provisionDomain(admin, target.domain, cred.user, cred.password);
    if (!existsSync(target.dir) || globalDomains.has(target.domain)) {
      console.log(`[${target.schema}] ${existsSync(target.dir) ? 'migrações no alvo globais' : 'sem migrações (só credencial)'}`);
      continue;
    }
    const { error, results } = await migrateTarget(access, target, direction);
    for (const r of results ?? []) console.log(`[${target.schema}] ${r.migrationName}: ${r.status}`);
    if (error) {
      failed = true;
      console.error(`[${target.schema}] falhou: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (direction === 'up' && !failed) {
    const domains = readdirSync(servicesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    for (const r of await migrateGlobals(access, all, { domains })) {
      const notes = [...r.adopted.map((a) => `${a} adotada da 001`), ...r.applied.map((a) => `${a.domain}/${a.name}`)];
      console.log(`[${r.name}] v${r.version} (${r.owner_domain})${notes.length > 0 ? `: ${notes.join(', ')}` : ''}`);
    }
  }
} catch (e) {
  failed = true;
  console.error(`falhou: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await admin.destroy();
}
process.exit(failed ? 1 : 0);

