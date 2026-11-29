#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startMysql } from '@koovela/testing/containers';
import { BASELINES_FILE, generateBaselines } from './baseline.ts';

/**
 * Passo do release que gera as baselines de tenant (spec 002, T030; research R5) num MySQL
 * descartável, a partir de todas as migrações de `services/`. `--check` só confere se o arquivo
 * versionado está em dia (sai com 1 se não estiver).
 */
const check = process.argv.includes('--check');
const services = fileURLToPath(new URL('../../../services/', import.meta.url));
const mysql = await startMysql();
try {
  const baselines = await generateBaselines({ host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' }, services);
  const text = `${JSON.stringify(baselines, null, 2)}\n`;
  if (check) {
    const current = readFileSync(BASELINES_FILE, 'utf8');
    if (current !== text) {
      console.error('✖ baselines desatualizadas: rode pnpm --filter @koovela/migrations baseline');
      process.exitCode = 1;
    } else console.log(`✔ baselines em dia (${baselines.length} domínio(s))`);
  } else {
    writeFileSync(BASELINES_FILE, text);
    console.log(`✔ ${baselines.length} baseline(s): ${baselines.map((b) => `${b.domain}@${b.version}`).join(', ') || 'nenhum domínio com migração de tenant'}`);
  }
} finally {
  await mysql.stop();
}
