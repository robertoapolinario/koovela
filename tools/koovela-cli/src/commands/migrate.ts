import { parseArgs, pending } from './args.ts';

/**
 * `pnpm koovela migrate …` (spec 002, T023): o executor único de migrações (REQ-TEN-030), pelo
 * `core`. A orquestração (globais → canário → demais, reprocessamento e rollback) chega na US2 (T047).
 */
export const MIGRATE_HELP = `uso: pnpm koovela migrate [opções]

  --globals                      só os espaços globais (koovela_platform, koovela_identity, koovela_projections) (T066)
  --domain <domínio>             só as migrações de um domínio
  --plan                         mostra o que seria aplicado, sem aplicar
  --reprocess <run_id>           reprocessa só os tenants pendentes de uma execução
  --rollback <run_id>            reverte uma execução em todos os tenants, em ordem inversa
  --inject-failure-tenant <id>   (teste) força falha num tenant

Sem opções: aplica tudo, na ordem globais → canário → demais (T047).`;

const FLAGS = new Set(['globals', 'domain', 'plan', 'reprocess', 'rollback', 'inject-failure-tenant', 'help']);

export function migrateCommand(argv: readonly string[]): number {
  const { flags, positional } = parseArgs(argv);
  if (flags.help || positional[0] === 'help') {
    console.log(MIGRATE_HELP);
    return 0;
  }
  const unknown = Object.keys(flags).filter((f) => !FLAGS.has(f));
  if (unknown.length > 0 || positional.length > 0) {
    console.error(`✖ opção desconhecida: ${[...unknown.map((f) => `--${f}`), ...positional].join(' ')}\n\n${MIGRATE_HELP}`);
    return 1;
  }
  return pending('migrate', flags.globals ? 'T066' : 'T047');
}
