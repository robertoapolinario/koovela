import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `pnpm ui:check`: trava de interface dos apps (prompt C da auditoria de telas; D56).
 *   - inline_style: `style={{…}}` em apps/<app>/app (estilo vem do CSS da @koovela/ui-web e dos tokens);
 *   - raw_value: cor hexadecimal ou medida em px literal em apps/<app>/app (.ts, .tsx e .css);
 *   - foreign_ui: componente de interface importado de biblioteca que não é a @koovela/ui-web (ou ui-native);
 *   - route_id: id de rota em apps/<app>/app/routes.ts fora do padrão dos frames do Figma (P19, KD7, W12-confirm).
 * Exceções em tools/ui-lock/allow.txt, uma por linha: `<regra> <caminho ou id> <quantidade> <motivo>`. A
 * quantidade é o teto de ocorrências no arquivo: crescer falha; diminuir também falha até a linha baixar o
 * número, e zerar pede para remover a linha. Assim a lista só diminui.
 */
export type Rule = 'inline_style' | 'raw_value' | 'foreign_ui' | 'route_id';
export interface Finding {
  readonly rule: Rule | 'stale_allow' | 'allow_shrank';
  readonly path: string;
  readonly count: number;
  readonly detail: string;
}
export interface Result {
  readonly errors: Finding[];
  readonly allowed: Finding[];
}

const APP_FILE = /^apps\/[^/]+\/app\/.+\.(tsx?|css)$/;
const TEST = /(\.test\.tsx?$|(^|\/)__tests__\/|(^|\/)e2e\/)/;
const INLINE_STYLE = /\bstyle=\{\{/g;
const HEX = /(?<![\w&/])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
const PX = /(?<![\w.-])\d+(?:\.\d+)?px\b/g;
const IMPORT_FROM = /(?:^|\n)\s*import\s[^'"]*?from\s*['"]([^'"]+)['"]/g;
/** Bibliotecas de componentes de interface: nos apps só entram pela @koovela/ui-web (web) ou ui-native (mobile). */
const FOREIGN_UI = /^(?:@radix-ui\/|@headlessui\/|@mui\/|@chakra-ui\/|@mantine\/|antd(?:\/|$)|@ark-ui\/|react-aria-components$|lucide-react$|react-icons(?:\/|$)|@heroicons\/|react-native-paper$|@rneui\/|native-base$|@gluestack-ui\/|tamagui$)/;
/** Padrão dos frames do Figma: letra(s) + 2 dígitos + sufixo de estado opcional (P26b), e variante em kebab-case. */
export const ROUTE_ID = /^[A-Z]{1,2}\d{1,2}[a-z]?(?:-[a-z0-9]+)*$/;
const ROUTE_ID_DECL = /\bid:\s*'([^']+)'/g;

const count = (re: RegExp, text: string) => [...text.matchAll(re)].length;
/** Comentários não contam: o exemplo "#fff" num comentário não é estilo. */
const stripComments = (text: string, css: boolean) =>
  css ? text.replace(/\/\*[\s\S]*?\*\//g, '') : text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

export function check(files: ReadonlyMap<string, string>, allow: readonly string[] = []): Result {
  const findings: Finding[] = [];
  for (const [path, raw] of files) {
    if (!APP_FILE.test(path) || TEST.test(path)) continue;
    const css = path.endsWith('.css');
    const text = stripComments(raw, css);
    const inline = css ? 0 : count(INLINE_STYLE, text);
    if (inline) findings.push({ rule: 'inline_style', path, count: inline, detail: `${inline} style={{…}}: use classe da @koovela/ui-web` });
    const values = count(HEX, text) + count(PX, text);
    if (values) findings.push({ rule: 'raw_value', path, count: values, detail: `${values} cor/medida literal: use token (var(--…) ou tokens.*)` });
    if (!css) {
      const foreign = [...text.matchAll(IMPORT_FROM)].map((m) => m[1]!).filter((s) => FOREIGN_UI.test(s));
      if (foreign.length) findings.push({ rule: 'foreign_ui', path, count: foreign.length, detail: `importa ${foreign.join(', ')}: use @koovela/ui-web` });
    }
    if (/^apps\/[^/]+\/app\/routes\.ts$/.test(path)) {
      for (const m of text.matchAll(ROUTE_ID_DECL)) {
        const id = m[1]!;
        if (!ROUTE_ID.test(id)) findings.push({ rule: 'route_id', path: `${path.split('/')[1]}:${id}`, count: 1, detail: `id "${id}" fora do padrão do Figma (ex.: P19, KD7, W12-confirm)` });
      }
    }
  }

  const entries = new Map<string, number>();
  for (const line of allow) {
    const l = line.trim();
    if (!l || l.startsWith('#')) continue;
    const [rule, path, n] = l.split(/\s+/);
    entries.set(`${rule} ${path}`, Number(n));
  }
  const errors: Finding[] = [];
  const allowed: Finding[] = [];
  const live = new Set<string>();
  for (const f of findings) {
    const key = `${f.rule} ${f.path}`;
    live.add(key);
    const cap = entries.get(key);
    if (cap === undefined) errors.push(f);
    else if (f.count > cap) errors.push({ ...f, detail: `${f.detail} (teto da exceção: ${cap})` });
    else if (f.count < cap) errors.push({ rule: 'allow_shrank', path: f.path, count: f.count, detail: `${f.rule} caiu de ${cap} para ${f.count}: baixe o número em tools/ui-lock/allow.txt` });
    else allowed.push(f);
  }
  for (const key of entries.keys()) {
    if (!live.has(key)) errors.push({ rule: 'stale_allow', path: key.split(' ')[1]!, count: 0, detail: `exceção "${key}" não vale mais: remova-a de tools/ui-lock/allow.txt` });
  }
  return { errors, allowed };
}

function main() {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const listed = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'apps'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter((p) => APP_FILE.test(p) && !p.includes('node_modules/'));
  const files = new Map<string, string>();
  for (const p of listed) {
    try {
      files.set(p, readFileSync(join(root, p), 'utf8'));
    } catch {
      // arquivo removido na árvore de trabalho
    }
  }
  const allow = readFileSync(join(root, 'tools/ui-lock/allow.txt'), 'utf8').split('\n');
  const { errors, allowed } = check(files, allow);
  for (const f of errors) console.error(`✖ ${f.rule} ${f.path}: ${f.detail}`);
  if (errors.length) process.exit(1);
  const total = allowed.reduce((n, f) => n + f.count, 0);
  console.log(`✔ ui-lock: sem estilo inline, valor literal, UI de fora nem id de rota fora do padrão (${allowed.length} exceções, ${total} ocorrências)`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
