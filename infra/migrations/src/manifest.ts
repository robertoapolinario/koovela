import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MigrationError, toLoadedMigration, type LoadedMigration } from './migration.ts';

/**
 * Manifesto das migrações para os bundles (spec 002, T071): as imagens `core` e `workers` levam um
 * único `main.mjs`, sem os arquivos de `services/*\/migrations`. O manifesto importa cada migração
 * estaticamente, com o checksum do arquivo, e o esbuild as embute. Assim o `workers` executa
 * reprocessamento e rollback pedidos pela tela G03 com as mesmas migrações (e checksums) do
 * repositório. Gerado por `pnpm --filter @koovela/migrations manifest`; o teste
 * `manifest.test.ts` falha no PR quando ele fica desatualizado.
 */
export interface ManifestEntry {
  readonly domain: string;
  readonly fileName: string;
  /** Caminho relativo à raiz do repositório. */
  readonly path: string;
  readonly checksum: string;
  readonly mod: Record<string, unknown>;
}

export const MANIFEST_FILE = fileURLToPath(new URL('./manifest.generated.ts', import.meta.url));
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const FILE = /^\d{4}_[a-z0-9_]+\.ts$/;

/** As migrações do manifesto, com as mesmas validações do carregamento do disco. */
export function migrationsFromManifest(entries: readonly ManifestEntry[]): LoadedMigration[] {
  const out: LoadedMigration[] = [];
  for (const e of entries) {
    const m = toLoadedMigration(e.domain, e.fileName, e.path, e.checksum, e.mod);
    if (out.some((x) => x.domain === m.domain && x.version === m.version)) throw new MigrationError('migration_duplicate_version', `${m.domain}/${e.fileName}: versão ${m.version} repetida`);
    out.push(m);
  }
  return out;
}

/** Fonte TypeScript do manifesto, a partir de `services/`. */
export async function renderManifest(servicesDir = join(ROOT, 'services')): Promise<string> {
  const rows: { domain: string; fileName: string; path: string; checksum: string; ident: string }[] = [];
  for (const d of (await readdir(servicesDir, { withFileTypes: true })).filter((x) => x.isDirectory()).map((x) => x.name).sort()) {
    const dir = join(servicesDir, d, 'migrations');
    let files: string[];
    try {
      files = (await readdir(dir)).filter((f) => FILE.test(f)).sort();
    } catch {
      continue;
    }
    for (const f of files) {
      const abs = join(dir, f);
      rows.push({
        domain: d,
        fileName: f,
        path: relative(ROOT, abs),
        checksum: createHash('sha256').update(await readFile(abs)).digest('hex'),
        ident: `m_${d}_${f.replace(/\.ts$/, '')}`,
      });
    }
  }
  const imports = rows.map((r) => `import * as ${r.ident} from '../../../${r.path}';`).join('\n');
  const entries = rows.map((r) => `  { domain: '${r.domain}', fileName: '${r.fileName}', path: '${r.path}', checksum: '${r.checksum}', mod: ${r.ident} },`).join('\n');
  return `// Gerado por \`pnpm --filter @koovela/migrations manifest\` (infra/migrations/src/manifest.ts). Não edite.
${imports}
import { migrationsFromManifest, type ManifestEntry } from './manifest.ts';

export const MANIFEST: readonly ManifestEntry[] = [
${entries}
];

/** Todas as migrações do repositório, embutidas no bundle. */
export const BUNDLED_MIGRATIONS = migrationsFromManifest(MANIFEST);
`;
}
