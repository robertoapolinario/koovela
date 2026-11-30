import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from './args.ts';
import { callCore, CoreError, type CallCore } from './core-client.ts';

/**
 * `pnpm koovela terms publish --type terms|privacy --version <v> --url <url> --file <arquivo>` (spec 005,
 * T016; REQ-NEG-061): publica uma versão nova dos termos ou da política, com o SHA-256 do arquivo. A
 * partir da vigência, o painel pede o aceite ao Proprietário antes de qualquer outra rota.
 */
export const TERMS_HELP = `uso: pnpm koovela terms publish --version <v> --url <url> --file <arquivo> [--type terms|privacy] [--effective-at <ISO>]`;

export async function termsCommand(argv: readonly string[], call: CallCore = callCore, read: (p: string) => Buffer = (p) => readFileSync(p)): Promise<number> {
  const { positional, flags } = parseArgs(argv);
  if (positional[0] !== 'publish' || typeof flags.version !== 'string' || typeof flags.url !== 'string' || typeof flags.file !== 'string') {
    console.log(TERMS_HELP);
    return 2;
  }
  const type = flags.type === 'privacy' ? 'privacy' : 'terms';
  const sha256 = createHash('sha256').update(read(flags.file)).digest('hex');
  try {
    await call({ method: 'POST', path: '/v1/internal/tenancy/terms-documents', body: { document_type: type, version: flags.version, url: flags.url, sha256, ...(typeof flags['effective-at'] === 'string' ? { effective_at: flags['effective-at'] } : {}) } });
    console.log(`✔ ${type} versão ${flags.version} publicada (sha256 ${sha256.slice(0, 12)}…); o painel pede o aceite a partir da vigência`);
    return 0;
  } catch (e) {
    console.error(`✖ ${e instanceof CoreError ? `${e.status} ${e.code}` : (e as Error).message}`);
    return 1;
  }
}
