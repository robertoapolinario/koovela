import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { build } from 'esbuild';

/**
 * Empacota um processo (gateway, core, workers) num único ESM para a imagem de produção.
 * Necessário porque os pacotes do workspace exportam TypeScript e o Node não remove tipos
 * dentro de node_modules. Uso: node tools/build/bundle.ts <entrada.ts> <saida.mjs>
 */
const [entry, outfile] = process.argv.slice(2);
if (!entry || !outfile) {
  console.error('uso: bundle.ts <entrada.ts> <saida.mjs>');
  process.exit(2);
}

function findPkgJson(pkgName: string, fromFile: string): string | undefined {
  let dir = dirname(resolve(fromFile));
  while (true) {
    const candidate = join(dir, 'node_modules', pkgName, 'package.json');
    if (existsSync(candidate)) return realpathSync(candidate);
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function copyPkgTree(pkgName: string, fromFile: string, destNodeModules: string, optional: boolean, seen: Set<string>): void {
  const pkgJsonPath = findPkgJson(pkgName, fromFile);
  if (!pkgJsonPath) {
    if (optional) return;
    throw new Error(`pacote ${pkgName} não encontrado a partir de ${fromFile}`);
  }
  const pkgDir = dirname(pkgJsonPath);
  if (seen.has(pkgDir)) return;
  seen.add(pkgDir);
  const target = join(destNodeModules, pkgName);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(pkgDir, target, { recursive: true, dereference: true });
  const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };
  for (const dep of Object.keys(pkg.dependencies ?? {})) copyPkgTree(dep, pkgJsonPath, destNodeModules, false, seen);
  for (const dep of Object.keys(pkg.optionalDependencies ?? {})) copyPkgTree(dep, pkgJsonPath, destNodeModules, true, seen);
}

const result = await build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: 'linked',
  minify: false,
  legalComments: 'linked',
  metafile: true,
  // sharp carrega @img/sharp-<plataforma>-<arch>/sharp.node dinamicamente em runtime.
  external: ['sharp'],
  // Binários nativos (ex.: @node-rs/argon2, hash de senha da equipe na spec 003) vão para junto do
  // main.mjs; o require do bundle os resolve a partir de /app.
  loader: { '.node': 'copy' },
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fu } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fu(import.meta.url); const __dirname = __dn(__filename);",
  },
});

const sharpImporters = Object.entries(result.metafile.inputs)
  .filter(([, meta]) => meta.imports.some((i) => i.path === 'sharp'))
  .map(([file]) => file);
if (sharpImporters.length > 0) {
  const destNm = join(dirname(outfile), 'node_modules');
  const seen = new Set<string>();
  for (const importer of sharpImporters) copyPkgTree('sharp', importer, destNm, false, seen);
}
console.log(`✔ ${outfile}`);
