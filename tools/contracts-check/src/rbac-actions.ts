import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

/**
 * Regra `rbac-actions` do `pnpm contracts:check` (spec 003, T044; REQ-IDN-051, SC-003): toda
 * operação dos OpenAPI declara `x-koovela-action`, e a ação existe na matriz
 * (packages/contracts/rbac/permissions.yaml). Operação sem ação ou com ação fora da matriz falha o PR.
 */
const METHODS = ['get', 'put', 'post', 'patch', 'delete', 'head', 'options'];

export interface Violation {
  readonly file: string;
  readonly operation: string;
  readonly problem: 'missing_action' | 'unknown_action';
  readonly action?: string;
}

export function checkRbacActions(files: ReadonlyMap<string, string>, matrixYaml: string): Violation[] {
  const actions = new Set(Object.keys((parse(matrixYaml) as { actions: Record<string, unknown> }).actions));
  const out: Violation[] = [];
  for (const [file, text] of files) {
    const doc = parse(text) as { paths?: Record<string, Record<string, { operationId?: string; 'x-koovela-action'?: string }>> };
    for (const [path, item] of Object.entries(doc.paths ?? {})) {
      for (const method of METHODS) {
        const op = item[method];
        if (!op) continue;
        const operation = op.operationId ?? `${method.toUpperCase()} ${path}`;
        const action = op['x-koovela-action'];
        if (!action) out.push({ file, operation, problem: 'missing_action' });
        else if (!actions.has(action)) out.push({ file, operation, problem: 'unknown_action', action });
      }
    }
  }
  return out;
}

function main() {
  const root = fileURLToPath(new URL('../../../packages/contracts/', import.meta.url));
  const files = new Map(readdirSync(`${root}openapi`).filter((f) => f.endsWith('.yaml')).map((f) => [`openapi/${f}`, readFileSync(`${root}openapi/${f}`, 'utf8')] as const));
  const v = checkRbacActions(files, readFileSync(`${root}rbac/permissions.yaml`, 'utf8'));
  if (v.length > 0) {
    console.error(v.map((x) => `✖ ${x.file} ${x.operation}: ${x.problem === 'missing_action' ? 'sem x-koovela-action' : `ação ${x.action} fora da matriz`}`).join('\n'));
    process.exit(1);
  }
  console.log(`✔ rbac-actions: ${files.size} contratos, toda operação com ação da matriz`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
