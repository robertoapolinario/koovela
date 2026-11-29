#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { MANIFEST_FILE, renderManifest } from './manifest.ts';

/** Gera `manifest.generated.ts` (spec 002, T071). `--check` só confere se está em dia. */
const text = await renderManifest();
if (process.argv.includes('--check')) {
  if (readFileSync(MANIFEST_FILE, 'utf8') !== text) {
    console.error('✖ manifesto de migrações desatualizado: rode pnpm --filter @koovela/migrations manifest');
    process.exitCode = 1;
  } else console.log('✔ manifesto de migrações em dia');
} else {
  writeFileSync(MANIFEST_FILE, text);
  console.log('✔ manifesto de migrações gerado');
}
