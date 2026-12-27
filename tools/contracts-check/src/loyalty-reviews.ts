import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Regra `loyalty-reviews` do `pnpm contracts:check` (spec 016, T014; REQ-AVA-042): avaliação nunca vale
 * ponto nem prêmio. A fidelidade (spec 015, `services/loyalty`) não pode citar evento de avaliação,
 * nem assinar o domínio inteiro por curinga.
 */
const REVIEW_EVENT = /engagement\.(?:review|\*|#)/;

export function checkLoyaltyReviews(files: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  for (const [file, text] of files) {
    text.split('\n').forEach((line, i) => {
      if (REVIEW_EVENT.test(line)) out.push(`${file}:${i + 1}`);
    });
  }
  return out;
}

/** Código do domínio e o contrato de eventos dele, quando existirem. */
export function loyaltyFiles(root: string): Map<string, string> {
  const paths: string[] = [];
  const service = join(root, 'services/loyalty');
  if (existsSync(service)) {
    for (const f of readdirSync(service, { recursive: true, encoding: 'utf8' })) {
      if (/\.(?:ts|json|ya?ml)$/.test(f) && !/(?:^|[\\/])node_modules[\\/]/.test(f)) paths.push(join(service, f));
    }
  }
  const contracts = join(root, 'packages/contracts/asyncapi');
  if (existsSync(contracts)) {
    for (const f of readdirSync(contracts)) if (f.startsWith('loyalty')) paths.push(join(contracts, f));
  }
  return new Map(paths.map((p) => [relative(root, p), readFileSync(p, 'utf8')] as const));
}

function main() {
  const files = loyaltyFiles(fileURLToPath(new URL('../../../', import.meta.url)));
  const v = checkLoyaltyReviews(files);
  if (v.length > 0) {
    console.error(v.map((x) => `✖ ${x}: a fidelidade não pode usar evento de avaliação (REQ-AVA-042)`).join('\n'));
    process.exit(1);
  }
  console.log(`✔ loyalty-reviews: ${files.size} arquivos da fidelidade, nenhum ligado a avaliação`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
