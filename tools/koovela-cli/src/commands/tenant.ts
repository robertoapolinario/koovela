import { parseArgs, pending } from './args.ts';

/**
 * `pnpm koovela tenant …` (spec 002, T023): operação de tenants pelo perfil SRE. Cada subcomando
 * chama o `core` pela API interna (`core-client.ts`); as ações chegam nas histórias indicadas.
 */
export const TENANT_HELP = `uso: pnpm koovela tenant <subcomando> [opções]

  provision --tenant-id <uuid> --key <idempotência> [--time] [--inject-failure N]
                                 provisiona um tenant (US1, T034)
  transition <tenant_id> --to <estado> --reason <motivo>
                                 muda o estado do tenant (US5, T062)
  list                           lista os tenants e o estado (US6, T067)
  seed --count <N>               cria N tenants sintéticos (US6, T067)
  restore <tenant_id> --point <instante>
                                 restaura um tenant num espaço separado (US7, T079)
  restore approve <restore_id> --justification <texto>
                                 aprova a troca pelo espaço restaurado (US7, T079)
  verify                         confere estrutura e grants de todos os tenants (T081)

Estados: provisioning, active, migration_pending, suspended, archived, provisioning_failed.`;

const TASKS: Record<string, string> = {
  provision: 'T034',
  transition: 'T062',
  list: 'T067',
  seed: 'T067',
  restore: 'T079',
  verify: 'T081',
};

export function tenantCommand(argv: readonly string[]): number {
  const { positional, flags } = parseArgs(argv);
  const sub = positional[0];
  if (!sub || flags.help || sub === 'help') {
    console.log(TENANT_HELP);
    return 0;
  }
  const task = TASKS[sub];
  if (!task) {
    console.error(`✖ subcomando desconhecido: tenant ${sub}\n\n${TENANT_HELP}`);
    return 1;
  }
  return pending(`tenant ${sub}`, task);
}
