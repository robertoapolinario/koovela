#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * `pnpm ops:alert-test [--rule <grupo>.*]` (spec 002, T083): roda os testes de regra de alerta com o
 * promtool (mesma imagem do infra/observability). Sem `--rule`, todos os grupos; com `--rule
 * tenancy.*`, só `alerts/__tests__/tenancy.test.yml`.
 */
const PROMTOOL = 'prom/prometheus@sha256:e04987641b57704f408e31f6373ba4138ecf27cb4a165d24aabb6c38fddd0f06';
const dir = fileURLToPath(new URL('../../../infra/observability/', import.meta.url));
const tests = `${dir}alerts/__tests__/`;
const args = process.argv.slice(2);
const rule = args.includes('--rule') ? args[args.indexOf('--rule') + 1] : undefined;
const group = rule?.replace(/\.\*$/, '').split('.')[0];
const files = group ? [`${group}.test.yml`] : readdirSync(tests).filter((f) => f.endsWith('.test.yml'));
const missing = files.filter((f) => !existsSync(tests + f));
if (missing.length > 0) {
  console.error(`✖ sem teste de regra: ${missing.join(', ')}`);
  process.exit(1);
}
const r = spawnSync('docker', ['run', '--rm', '--entrypoint', 'promtool', '-v', `${dir}:/o`, '-w', '/o/alerts/__tests__', PROMTOOL, 'test', 'rules', ...files], { stdio: 'inherit' });
process.exit(r.status ?? 1);
