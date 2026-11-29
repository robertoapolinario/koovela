import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MANIFEST_FILE, renderManifest } from './manifest.ts';
import { loadAllMigrations } from './migration.ts';

// T071 — o manifesto embutido nos bundles é exatamente o que está em services/.
const SERVICES = fileURLToPath(new URL('../../../services/', import.meta.url));

describe('manifesto de migrações', () => {
  it('está em dia com services/ (regenerar: pnpm --filter @koovela/migrations manifest)', async () => {
    expect(readFileSync(MANIFEST_FILE, 'utf8')).toBe(await renderManifest());
  });

  it('as migrações embutidas são as do disco, com os mesmos checksums', async () => {
    const { BUNDLED_MIGRATIONS } = await import('./manifest.generated.ts');
    const disk = await loadAllMigrations(SERVICES);
    const view = (ms: readonly { domain: string; version: number; name: string; phase: string; space: string; checksum: string; appendOnly: readonly string[] }[]) =>
      ms.map((m) => ({ domain: m.domain, version: m.version, name: m.name, phase: m.phase, space: m.space, checksum: m.checksum, appendOnly: m.appendOnly }));
    expect(view(BUNDLED_MIGRATIONS)).toEqual(view(disk));
  }, 30_000);
});
