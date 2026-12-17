import type { MigrateRequest, MigrationRunner } from '@koovela/svc-tenancy';
import { parseArgs } from './args.ts';

/**
 * `pnpm koovela migrate …` (spec 002, T047; REQ-TEN-030; quickstart §3): o executor único de
 * migrações, com a credencial do executor (`koovela_migrator`). Roda o orquestrador do `tenancy` no
 * próprio processo, na rede dos hosts: globais → canário → demais, reprocessamento e rollback.
 */
export const MIGRATE_HELP = `uso: pnpm koovela migrate [opções]

  --globals                      só os espaços globais (koovela_platform, koovela_identity, koovela_projections)
  --domain <domínio>             só as migrações de um domínio
  --defer-blocked-contracts      deixa de fora a contract que o portão bloquearia (e o que vem
                                 depois dela no domínio); o deploy usa antes da troca de versão
  --plan                         mostra o que seria aplicado, sem aplicar
  --reprocess <run_id>           reprocessa só os tenants pendentes de uma execução
  --rollback <run_id>            reverte uma execução em todos os tenants, em ordem inversa
  --inject-failure-tenant <id>   (teste, só local/test) força falha num tenant
  --operator <id>                id técnico de quem executa (padrão: KOOVELA_OPERATOR ou "cli")

Sem opções: aplica tudo, na ordem globais → canário → demais.
Saída 0: completed. Saída 3: completed_with_failures (falha isolada; tenants em migration_pending).
Saída 1: canary_failed, failed ou recusa (trava, portão de contract, opção inválida).`;

const FLAGS = new Set(['globals', 'domain', 'defer-blocked-contracts', 'plan', 'reprocess', 'rollback', 'inject-failure-tenant', 'operator', 'help']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type OpenRunner = () => Promise<MigrationRunner>;

const openDefault: OpenRunner = async () => (await import('@koovela/svc-tenancy')).openMigrationRunner();

interface Summary {
  run_id: string;
  kind: string;
  status: string;
  canary: readonly string[];
  succeeded: number;
  failed: number;
  pending: number;
  target: Readonly<Record<string, number>>;
  deferredContracts?: readonly { domain: string; name: string; behind: number }[];
}

const versions = (t: Readonly<Record<string, number>>) => Object.entries(t).map(([d, v]) => `${d}@${v}`).join(', ') || 'nenhum domínio';

function report(s: Summary): number {
  const ok = s.status === 'completed';
  const line = `${ok ? '✔' : '✖'} ${s.kind} ${s.run_id}: ${s.status} (alvo ${versions(s.target)}; canário ${s.canary.length}; ${s.succeeded} ok, ${s.failed} com falha, ${s.pending} sem tentar)`;
  if (ok) console.log(line);
  else console.error(line);
  if (s.failed > 0) console.error(`  reprocessar: pnpm koovela migrate --reprocess ${s.run_id}`);
  for (const d of s.deferredContracts ?? []) console.log(`⏸ contract ${d.domain}/${d.name} adiada: ${d.behind} tenant(s) abaixo da versão anterior; roda na execução seguinte`);
  return ok ? 0 : s.status === 'completed_with_failures' ? 3 : 1;
}

export async function migrateCommand(argv: readonly string[], open: OpenRunner = openDefault): Promise<number> {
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
  for (const f of ['domain', 'reprocess', 'rollback', 'inject-failure-tenant', 'operator'] as const) {
    if (flags[f] === true) {
      console.error(`✖ --${f} exige um valor`);
      return 1;
    }
  }
  const actions = (['globals', 'plan', 'reprocess', 'rollback'] as const).filter((f) => flags[f] !== undefined);
  if (flags['defer-blocked-contracts'] !== undefined && (flags['defer-blocked-contracts'] !== true || actions.length > 0)) {
    console.error('✖ --defer-blocked-contracts não leva valor e só vale para aplicar (sem --globals, --plan, --reprocess ou --rollback)');
    return 1;
  }
  if (actions.length > 1) {
    console.error(`✖ use só uma de --globals, --plan, --reprocess e --rollback`);
    return 1;
  }
  for (const f of ['reprocess', 'rollback', 'inject-failure-tenant'] as const) {
    const v = flags[f];
    if (typeof v === 'string' && !UUID.test(v)) {
      console.error(`✖ --${f} exige um UUIDv7`);
      return 1;
    }
  }
  const operator = (typeof flags.operator === 'string' ? flags.operator : process.env.KOOVELA_OPERATOR) ?? 'cli';
  if (operator.includes('@')) {
    console.error('✖ --operator é um id técnico, nunca e-mail');
    return 1;
  }
  const req: MigrateRequest = {
    operator,
    domain: typeof flags.domain === 'string' ? flags.domain : undefined,
    deferBlockedContracts: flags['defer-blocked-contracts'] === true ? true : undefined,
    injectFailureTenant: typeof flags['inject-failure-tenant'] === 'string' ? flags['inject-failure-tenant'] : undefined,
  };

  const fail = (e: unknown) => {
    const code = (e as { code?: unknown }).code;
    console.error(`✖ ${typeof code === 'string' ? `${code}: ` : ''}${e instanceof Error ? e.message : String(e)}`);
    return 1;
  };
  let runner: MigrationRunner;
  try {
    runner = await open();
  } catch (e) {
    return fail(e); // configuração ausente ou banco fora do ar
  }
  try {
    if (flags.globals) {
      for (const g of await runner.globals()) {
        const notes = [...g.adopted.map((a) => `${a} adotada da 001`), ...g.applied.map((a) => `${a.domain}/${a.name}`)];
        console.log(`✔ ${g.name} v${g.version} (dono ${g.owner_domain})${notes.length > 0 ? `: ${notes.join(', ')}` : ''}`);
      }
      return 0;
    }
    if (flags.plan) {
      const p = await runner.plan(req);
      console.log(`alvo: ${versions(p.target)}`);
      console.log(`canário (${p.canary.length}): ${p.canary.join(', ') || '—'}`);
      console.log(`demais: ${p.rest} · tenants com migração pendente: ${p.behind}`);
      for (const b of p.contractBlocks) console.error(`✖ contract ${b.domain}/${b.name} bloqueada: ${b.behind} tenant(s) abaixo da versão anterior`);
      return p.contractBlocks.length > 0 ? 1 : 0;
    }
    if (typeof flags.reprocess === 'string') return report(await runner.reprocess(flags.reprocess, req));
    if (typeof flags.rollback === 'string') return report(await runner.rollback(flags.rollback, req));
    return report(await runner.apply(req));
  } catch (e) {
    return fail(e);
  } finally {
    await runner.close();
  }
}
