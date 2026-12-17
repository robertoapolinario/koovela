import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `pnpm wiring:check`: portão do PR contra trabalho declarado pronto sem estar ligado ao produto.
 *   - orphan_domain: serviço de domínio (services/<d>, sem Dockerfile próprio) fora dos registries dos runtimes;
 *   - orphan_routes: função register…Routes que nenhum arquivo de produção do pacote importa;
 *   - orphan_screen: tela em apps/<app>/app/routes/ fora do routes.ts e não importada por outra tela;
 *   - hollow_test: arquivo de teste em que toda asserção só confere existência (typeof, toBeDefined);
 *   - unrun_test: arquivo .test.ts(x) num app sem script `test` (o turbo nunca o roda; o KD2 da 012 passou assim).
 * Exceções revisadas em tools/wiring-check/allow.txt (`<regra> <caminho> <motivo>`); exceção que deixou
 * de valer também falha, para a lista só diminuir.
 */
export type Rule = 'orphan_domain' | 'orphan_routes' | 'orphan_screen' | 'hollow_test' | 'unrun_test';
export interface Finding {
  readonly rule: Rule | 'stale_allow';
  readonly path: string;
  readonly detail: string;
}
export interface Result {
  readonly errors: Finding[];
  readonly allowed: Finding[];
}

const TEST = /(\.test\.tsx?$|(^|\/)__tests__\/)/;
const SOURCE = /\.tsx?$/;
const ROUTES_FN = /export\s+(?:async\s+function|function|const)\s+(register[A-Z]\w*Routes)\b/;
const IMPORT = /(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;
const EXPECT_LINE = /\bexpect\(/;
const EXISTENCE_ONLY = /typeof\s|\.toBeDefined\(\)/;

const stripExt = (p: string) => p.replace(/\.(tsx?|jsx?)$/, '');

/** Módulos (sem extensão) importados por caminho relativo a partir de `file`. */
function importsOf(file: string, content: string): string[] {
  const out: string[] = [];
  for (const m of content.matchAll(IMPORT)) out.push(stripExt(normalize(join(dirname(file), m[1]!))));
  return out;
}

export function check(files: ReadonlyMap<string, string>, allow: readonly string[] = []): Result {
  const findings: Finding[] = [];
  const paths = [...files.keys()];
  const prod = paths.filter((p) => SOURCE.test(p) && !TEST.test(p));
  const importedBy = new Map<string, string[]>();
  for (const p of prod) {
    for (const mod of importsOf(p, files.get(p)!)) importedBy.set(mod, [...(importedBy.get(mod) ?? []), p]);
  }
  const importedElsewhere = (file: string, scope: string) =>
    (importedBy.get(stripExt(file)) ?? []).some((i) => i !== file && i.startsWith(scope));

  // orphan_domain
  const registries = paths.filter((p) => /^runtimes\/[^/]+\/src\/registry\.ts$/.test(p)).map((p) => files.get(p)!).join('\n');
  for (const p of paths) {
    const m = /^services\/([^/]+)\/package\.json$/.exec(p);
    if (!m || files.has(`services/${m[1]}/Dockerfile`)) continue;
    const name = (JSON.parse(files.get(p)!) as { name?: string }).name;
    if (name && !registries.includes(`'${name}'`)) {
      findings.push({ rule: 'orphan_domain', path: `services/${m[1]}`, detail: `${name} não está em nenhum runtimes/*/src/registry.ts` });
    }
  }

  // orphan_routes
  for (const p of prod) {
    const m = ROUTES_FN.exec(files.get(p)!);
    const pkg = /^(services|runtimes|packages)\/[^/]+\//.exec(p)?.[0];
    if (!m || !pkg) continue;
    if (!importedElsewhere(p, pkg)) findings.push({ rule: 'orphan_routes', path: p, detail: `${m[1]} não é importada por nenhum arquivo de produção de ${pkg}` });
  }

  // orphan_screen
  for (const r of paths.filter((p) => /^apps\/[^/]+\/app\/routes\.ts$/.test(p))) {
    const app = r.slice(0, -'routes.ts'.length);
    const table = files.get(r)!;
    for (const p of prod.filter((x) => x.startsWith(`${app}routes/`) && x.endsWith('.tsx'))) {
      const rel = p.slice(app.length);
      if (table.includes(`'${rel}'`) || importedElsewhere(p, app)) continue;
      findings.push({ rule: 'orphan_screen', path: p, detail: `fora de ${r} e não importada por outra tela` });
    }
  }

  // hollow_test
  for (const p of paths.filter((x) => TEST.test(x) && SOURCE.test(x))) {
    const asserts = files.get(p)!.split('\n').filter((l) => EXPECT_LINE.test(l));
    if (asserts.length > 0 && asserts.every((l) => EXISTENCE_ONLY.test(l))) {
      findings.push({ rule: 'hollow_test', path: p, detail: `as ${asserts.length} asserções só conferem existência (typeof/toBeDefined)` });
    }
  }

  // unrun_test (apps/): o pacote dono é o package.json mais próximo acima do arquivo. Serviços e pacotes nascem
  // do template com o script `test`; os apps web nasceram só com test:a11y.
  const manifests = paths.filter((p) => p.startsWith('apps/') && p.endsWith('/package.json')).map((p) => p.slice(0, -'package.json'.length));
  for (const p of paths.filter((x) => /\.test\.tsx?$/.test(x) && !x.includes('/e2e/'))) {
    const owner = manifests.filter((m) => p.startsWith(m)).sort((a, b) => b.length - a.length)[0];
    if (!owner) continue;
    const scripts = (JSON.parse(files.get(`${owner}package.json`)!) as { scripts?: Record<string, string> }).scripts ?? {};
    if (!scripts.test) findings.push({ rule: 'unrun_test', path: p, detail: `${owner}package.json não tem script "test": o teste nunca roda` });
  }

  const entries = allow
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split(/\s+/))
    .map(([rule, path]) => `${rule} ${path}`);
  const allowSet = new Set(entries);
  const key = (f: Finding) => `${f.rule} ${f.path}`;
  const errors = findings.filter((f) => !allowSet.has(key(f)));
  const allowed = findings.filter((f) => allowSet.has(key(f)));
  const live = new Set(findings.map(key));
  for (const e of entries) {
    if (!live.has(e)) errors.push({ rule: 'stale_allow', path: e.split(' ')[1]!, detail: `exceção "${e}" não vale mais: remova-a de tools/wiring-check/allow.txt` });
  }
  return { errors, allowed };
}

function main() {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const listed = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'services', 'runtimes', 'packages', 'apps'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter((p) => p && (SOURCE.test(p) || p.endsWith('/package.json') || p.endsWith('/Dockerfile')) && !p.includes('node_modules/'));
  const files = new Map<string, string>();
  for (const p of listed) {
    try {
      files.set(p, readFileSync(join(root, p), 'utf8'));
    } catch {
      // arquivo removido na árvore de trabalho
    }
  }
  const allow = readFileSync(join(root, 'tools/wiring-check/allow.txt'), 'utf8').split('\n');
  const { errors, allowed } = check(files, allow);
  for (const f of allowed) console.warn(`⚠ ${f.rule} ${f.path}: ${f.detail} (exceção em allow.txt)`);
  for (const f of errors) console.error(`✖ ${f.rule} ${f.path}: ${f.detail}`);
  if (errors.length) process.exit(1);
  console.log(`✔ wiring-check: domínios, rotas e telas ligados; testes com asserção de comportamento (${allowed.length} exceções)`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
