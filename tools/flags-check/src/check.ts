import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

/**
 * `pnpm flags:check` (spec 004, T058; REQ-FLG-013/014, SC-007): portão do PR que confere
 *   - chave usada no código (`isEnabled('…')`, `useFlag('…')`, `withFlag('…')`, `"flag": "…"` no contrato
 *     de UI) e ausente do `flags.yaml` → falha; chave do cadastro sem uso no código → aviso;
 *   - flag `release` vencida há mais de 30 dias cujo código o PR toca → falha (até remover ou renovar
 *     a data com justificativa);
 *   - flag `release` sem teste com `withFlag(chave, [true, false])` → falha.
 */
export interface FlagDef {
  readonly type: 'release' | 'kill_switch' | 'ops';
  readonly remove_by?: string;
}
export interface Finding {
  readonly level: 'error' | 'warning';
  readonly rule: 'unknown_flag' | 'unused_flag' | 'expired_flag_touched' | 'release_without_test';
  readonly flag: string;
  readonly detail: string;
}

const USE = /\b(?:isEnabled|useFlag|withFlag)\(\s*['"]([a-z0-9_]+\.[a-z0-9_]+)['"]/g;
const NAV = /"flag"\s*:\s*"([a-z0-9_]+\.[a-z0-9_]+)"/g;
const WITH = /\bwithFlag\(\s*['"]([a-z0-9_]+\.[a-z0-9_]+)['"]\s*,\s*\[\s*(true\s*,\s*false|false\s*,\s*true)\s*\]/g;
const DAY = 86_400_000;

export interface Sources {
  /** caminho → conteúdo (código e testes). */
  readonly files: ReadonlyMap<string, string>;
  /** Arquivos alterados no PR. */
  readonly changed: ReadonlySet<string>;
}

export function check(defs: Readonly<Record<string, FlagDef>>, src: Sources, today: Date): Finding[] {
  const out: Finding[] = [];
  const usedIn = new Map<string, Set<string>>();
  const tested = new Set<string>();
  for (const [path, text] of src.files) {
    const isTest = /\.(test|spec)\.tsx?$/.test(path) || path.includes('/__tests__/') || path.includes('/e2e/');
    for (const re of [USE, NAV]) {
      for (const m of text.matchAll(re)) {
        const key = m[1] as string;
        if (!usedIn.has(key)) usedIn.set(key, new Set());
        if (!isTest || re === NAV) usedIn.get(key)?.add(path);
        else usedIn.get(key)?.add(path);
      }
    }
    if (isTest) for (const m of text.matchAll(WITH)) tested.add(m[1] as string);
  }
  for (const [key, paths] of usedIn) {
    if (!(key in defs)) out.push({ level: 'error', rule: 'unknown_flag', flag: key, detail: `usada em ${[...paths].sort().join(', ')} e ausente de packages/contracts/flags/flags.yaml` });
  }
  for (const [key, def] of Object.entries(defs)) {
    const paths = usedIn.get(key);
    if (!paths?.size) out.push({ level: 'warning', rule: 'unused_flag', flag: key, detail: 'no cadastro e sem uso no código' });
    if (def.type !== 'release') continue;
    if (!tested.has(key)) out.push({ level: 'error', rule: 'release_without_test', flag: key, detail: `sem teste com withFlag('${key}', [true, false]) (REQ-FLG-013)` });
    if (def.remove_by) {
      const overdue = (today.getTime() - new Date(`${def.remove_by}T00:00:00Z`).getTime()) / DAY;
      const touched = [...(paths ?? [])].filter((p) => src.changed.has(p));
      if (overdue > 30 && touched.length) out.push({ level: 'error', rule: 'expired_flag_touched', flag: key, detail: `vencida em ${def.remove_by} (há ${Math.floor(overdue)} dias) e o PR toca ${touched.join(', ')}: remova a flag ou renove a data com justificativa` });
    }
  }
  return out;
}

const SCAN = ['apps', 'packages', 'services', 'runtimes'];
const SKIP = /(^|\/)(node_modules|dist|build|\.react-router|generated|__generated__)(\/|$)/;

function walk(root: string, dir: string, out: Map<string, string>): void {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = relative(root, full);
    if (SKIP.test(rel)) continue;
    const st = statSync(full);
    if (st.isDirectory()) walk(root, full, out);
    else if (/\.(tsx?|json)$/.test(name) && st.size < 512_000) out.set(rel, readFileSync(full, 'utf8'));
  }
}

function main() {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const baseArg = process.argv.indexOf('--base');
  const base = baseArg > 0 ? process.argv[baseArg + 1] : undefined;
  const defs = (parse(readFileSync(`${root}packages/contracts/flags/flags.yaml`, 'utf8')) as { flags: Record<string, FlagDef> }).flags;
  const files = new Map<string, string>();
  for (const d of SCAN) walk(root, join(root, d), files);
  const changed = new Set(base ? execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean) : []);
  const findings = check(defs, { files, changed }, new Date());
  for (const f of findings) (f.level === 'error' ? console.error : console.warn)(`${f.level === 'error' ? '✖' : '⚠'} ${f.flag}: ${f.detail}`);
  const errors = findings.filter((f) => f.level === 'error');
  if (errors.length) process.exit(1);
  console.log(`✔ flags-check: ${Object.keys(defs).length} flags no cadastro, código e testes em dia`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
