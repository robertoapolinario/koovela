import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { parse } from 'yaml';

/**
 * Gera `packages/platform/flags/src/generated/definitions.ts` a partir de
 * `packages/contracts/flags/flags.yaml` (spec 004, T033): as definições embutidas e o tipo `FlagKey`
 * (`isEnabled` só aceita chaves existentes). `--check` falha se o gerado estiver desatualizado.
 */
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const out = `${root}packages/platform/flags/src/generated/definitions.ts`;

export function render(yamlText: string, schemaText: string): string {
  const doc = parse(yamlText) as { flags: Record<string, unknown> };
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats.default(ajv);
  const validate = ajv.compile(JSON.parse(schemaText) as object);
  if (!validate(doc)) throw new Error(`flags.yaml inválido: ${JSON.stringify(validate.errors)}`);
  const keys = Object.keys(doc.flags).sort();
  const defs = Object.fromEntries(keys.map((k) => [k, { client: false, ...(doc.flags[k] as object) }]));
  return `// Gerado por \`pnpm flags:generate\` de packages/contracts/flags/flags.yaml. Não edite.
import type { FlagDefinition } from '../types.ts';

export const FLAG_KEYS = ${JSON.stringify(keys)} as const;
export type FlagKey = (typeof FLAG_KEYS)[number];
export const DEFINITIONS: Readonly<Record<FlagKey, FlagDefinition>> = ${JSON.stringify(defs, null, 2)};
`;
}

function main() {
  const text = render(readFileSync(`${root}packages/contracts/flags/flags.yaml`, 'utf8'), readFileSync(`${root}packages/contracts/flags/flags.schema.json`, 'utf8'));
  if (process.argv.includes('--check')) {
    if (!existsSync(out) || readFileSync(out, 'utf8') !== text) {
      console.error('✖ flags: definitions.ts desatualizado (rode pnpm flags:generate)');
      process.exit(1);
    }
    console.log('✔ flags: definições em dia');
    return;
  }
  writeFileSync(out, text);
  console.log('✔ flags: definições geradas');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
