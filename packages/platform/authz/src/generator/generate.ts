import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { parse } from 'yaml';
import type { Cell, Matrix } from '../matrix.ts';

/**
 * `pnpm rbac:generate` (spec 003, T042; REQ-IDN-050/051): valida `permissions.yaml` pelo schema e
 * gera `src/generated/matrix.ts` (a matriz tipada) e um arquivo Vitest por ação, com um teste por
 * célula (papel × ação × escopo). `--check` falha se o gerado estiver desatualizado (CI).
 */
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const pkg = fileURLToPath(new URL('../', import.meta.url));
const YAML_PATH = `${root}packages/contracts/rbac/permissions.yaml`;
const SCHEMA_PATH = `${root}packages/contracts/rbac/permissions.schema.json`;

export function loadMatrix(yamlText = readFileSync(YAML_PATH, 'utf8')): Matrix {
  const data = parse(yamlText) as unknown;
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  const validate = ajv.compile(JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as object);
  if (!validate(data)) throw new Error(`permissions.yaml inválido: ${ajv.errorsText(validate.errors)}`);
  const m = data as Matrix;
  for (const [id, rule] of Object.entries(m.actions)) {
    for (const role of Object.keys(rule.cells)) if (!m.roles.includes(role as never)) throw new Error(`${id}: papel desconhecido ${role}`);
    for (const cell of Object.values(rule.cells)) {
      if (typeof cell === 'object' && !(m.grantable ?? []).includes(cell.allow_if_granted)) throw new Error(`${id}: permissão ${cell.allow_if_granted} fora de grantable`);
    }
  }
  return m;
}

/** Resultado esperado de cada célula, no contexto canônico do teste gerado. */
export interface CellCase {
  readonly role: string;
  readonly cell: string;
  /** [nome do caso, contexto, esperado] */
  readonly checks: readonly (readonly [string, Record<string, unknown>, 'allow' | 'forbidden'])[];
}

export function casesFor(m: Matrix, action: string): CellCase[] {
  const rule = m.actions[action];
  if (!rule) throw new Error(action);
  return m.roles.map((role) => {
    const cell: Cell | 'absent' = rule.pending ? 'deny' : (rule.cells[role] ?? 'absent');
    const label = typeof cell === 'object' ? `allow_if_granted:${cell.allow_if_granted}` : cell;
    const base = { role, granted: false, support: false, inScope: true };
    const yes = (n: string, o: Record<string, unknown>) => [n, { ...base, ...o }, 'allow'] as const;
    const no = (n: string, o: Record<string, unknown>) => [n, { ...base, ...o }, 'forbidden'] as const;
    if (rule.scope === 'public') return { role, cell: 'public', checks: [yes('qualquer um', {})] };
    if (rule.scope === 'internal') return { role, cell: 'internal', checks: [no('nenhum papel', {})] };
    if (cell === 'allow') return { role, cell: label, checks: [yes('permitido', {})] };
    if (cell === 'allow_scoped') return { role, cell: label, checks: [yes('dentro do escopo', {}), no('fora do escopo', { inScope: false })] };
    if (cell === 'allow_in_support_session') return { role, cell: label, checks: [yes('em sessão de suporte', { support: true }), no('fora de sessão de suporte', {})] };
    if (typeof cell === 'object') return { role, cell: label, checks: [yes('com a permissão concedida', { granted: true }), no('sem a permissão concedida', {})] };
    return { role, cell: label, checks: [no('negado', { granted: true, support: true })] };
  });
}

const fileName = (action: string) => `${action.replace(/\./g, '_')}.test.ts`;

/** Operações dos OpenAPI: método, caminho e ação (o gateway decide a ação pela rota). */
export function loadRoutes(): { method: string; path: string; action: string }[] {
  const dir = `${root}packages/contracts/openapi/`;
  const out: { method: string; path: string; action: string }[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.yaml')).sort()) {
    const doc = parse(readFileSync(dir + f, 'utf8')) as { paths?: Record<string, Record<string, { 'x-koovela-action'?: string }>> };
    for (const [path, item] of Object.entries(doc.paths ?? {})) {
      for (const [method, op] of Object.entries(item)) {
        if (op && typeof op === 'object' && op['x-koovela-action']) out.push({ method: method.toUpperCase(), path, action: op['x-koovela-action'] });
      }
    }
  }
  return out;
}

export function render(m: Matrix, routes: readonly { method: string; path: string; action: string }[] = []): Map<string, string> {
  const out = new Map<string, string>();
  const header = '// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.\n';
  out.set('routes.ts', `// Gerado por \`pnpm rbac:generate\` de packages/contracts/openapi/*.yaml. Não edite.\n\nexport const ROUTES: readonly { readonly method: string; readonly path: string; readonly action: string }[] = ${JSON.stringify(routes, null, 2)};\n`);
  out.set('matrix.ts', `${header}import type { Matrix } from '../matrix.ts';\n\nexport const MATRIX_VERSION = ${m.version};\n\nexport const matrix: Matrix = ${JSON.stringify(m, null, 2)};\n\nexport type ActionId =\n${Object.keys(m.actions).map((a) => `  | '${a}'`).join('\n')};\n`);
  for (const action of Object.keys(m.actions)) {
    const rule = m.actions[action] as Matrix['actions'][string];
    const cases = casesFor(m, action);
    const body = cases
      .flatMap((c) => c.checks.map(([name, ctx, expected]) => `  it(${JSON.stringify(`${c.role} (${c.cell}) — ${name}`)}, () => {\n    expect(decide(${JSON.stringify(action)}, ${JSON.stringify(ctx)})).toBe('${expected}');\n  });`))
      .join('\n');
    out.set(
      `__tests__/${fileName(action)}`,
      `${header}import { describe, expect, it } from 'vitest';\nimport { decide } from '../../__tests__/cell-harness.ts';\n\ndescribe(${JSON.stringify(`${action} (${rule.scope})`)}, () => {\n${body}\n});\n`,
    );
  }
  return out;
}

function main() {
  const check = process.argv.includes('--check');
  const files = render(loadMatrix(), loadRoutes());
  const dir = `${pkg}generated/`;
  if (check) {
    const stale = [...files].filter(([f, c]) => {
      try {
        return readFileSync(dir + f, 'utf8') !== c;
      } catch {
        return true;
      }
    });
    const existing = readdirSync(`${dir}__tests__`).map((f) => `__tests__/${f}`);
    const extra = existing.filter((f) => !files.has(f));
    if (stale.length || extra.length) {
      console.error(`✖ rbac: gerado desatualizado (${[...stale.map(([f]) => f), ...extra].join(', ')}); rode \`pnpm rbac:generate\``);
      process.exit(1);
    }
    console.log(`✔ rbac: ${files.size - 2} ações em dia`);
    return;
  }
  rmSync(`${dir}__tests__`, { recursive: true, force: true });
  mkdirSync(`${dir}__tests__`, { recursive: true });
  for (const [f, c] of files) writeFileSync(dir + f, c);
  console.log(`✔ rbac: matriz v${loadMatrix().version}, ${files.size - 2} ações, testes gerados`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
