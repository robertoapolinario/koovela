import { parseArgs, pending } from './args.ts';
import { callCore, CoreError, type CallCore } from './core-client.ts';

/**
 * `pnpm koovela tenant …` (spec 002, T023): operação de tenants pelo perfil SRE. Cada subcomando
 * chama o `core` pela API interna (`core-client.ts`); as ações chegam nas histórias indicadas.
 */
export const TENANT_HELP = `uso: pnpm koovela tenant <subcomando> [opções]

  provision --tenant-id <uuidv7> --key <idempotência> [--time] [--inject-failure N] [--synthetic]
                                 provisiona um tenant e espera active ou provisioning_failed;
                                 --inject-failure só vale em local/test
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
  transition: 'T062',
  list: 'T067',
  seed: 'T067',
  restore: 'T079',
  verify: 'T081',
};

export interface TenantDeps {
  readonly call: CallCore;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** Espera máxima por active/provisioning_failed (REQ-TEN-020: p95 < 2 min). */
  readonly timeoutMs: number;
}

const defaults: TenantDeps = {
  call: callCore,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  timeoutMs: 180_000,
};

interface ProvisioningRequest {
  request_id: string;
  status: string;
}
interface Tenant {
  state: string;
  state_reason: string | null;
  domain_versions: Record<string, number>;
}

/** `tenant provision` (T034): pede pela API interna e acompanha até o estado final. */
async function provision(flags: Readonly<Record<string, string | true>>, deps: TenantDeps): Promise<number> {
  const tenantId = flags['tenant-id'];
  const key = flags.key;
  if (typeof tenantId !== 'string' || typeof key !== 'string') {
    console.error('✖ tenant provision exige --tenant-id <uuidv7> e --key <idempotência>');
    return 1;
  }
  const inject = flags['inject-failure'];
  if (inject !== undefined && !(typeof inject === 'string' && /^[1-9]\d?$/.test(inject))) {
    console.error('✖ --inject-failure exige um número de 1 a 99');
    return 1;
  }
  const operator = typeof flags.operator === 'string' ? flags.operator : process.env.KOOVELA_OPERATOR;
  const started = deps.now();
  try {
    const req = await deps.call<ProvisioningRequest>({
      method: 'POST',
      path: '/v1/internal/tenancy/tenants',
      body: { tenant_id: tenantId, synthetic: flags.synthetic === true },
      idempotencyKey: key,
      ...(operator ? { operator } : {}),
      ...(typeof inject === 'string' ? { headers: { 'x-koovela-inject-failure': inject } } : {}),
    });
    console.log(`pedido ${req.request_id} (${req.status})`);
    for (;;) {
      const t = await deps.call<Tenant>({ method: 'GET', path: `/v1/internal/tenancy/tenants/${tenantId}` });
      const elapsed = ((deps.now() - started) / 1000).toFixed(1);
      if (t.state === 'active' || t.state === 'provisioning_failed') {
        const versions = Object.entries(t.domain_versions).map(([d, v]) => `${d}@${v}`).join(', ') || 'sem domínios com tabelas de tenant';
        const time = flags.time ? ` em ${elapsed} s` : '';
        if (t.state === 'active') {
          console.log(`✔ ${tenantId} active${time} (${versions})`);
          return 0;
        }
        console.error(`✖ ${tenantId} provisioning_failed${time} (${t.state_reason ?? 'sem código'})`);
        return 1;
      }
      if (deps.now() - started > deps.timeoutMs) {
        console.error(`✖ ${tenantId} ainda em ${t.state} depois de ${elapsed} s`);
        return 1;
      }
      await deps.sleep(1000);
    }
  } catch (e) {
    console.error(`✖ ${e instanceof CoreError ? e.message : String(e)}`);
    return 1;
  }
}

export async function tenantCommand(argv: readonly string[], deps: TenantDeps = defaults): Promise<number> {
  const { positional, flags } = parseArgs(argv);
  const sub = positional[0];
  if (!sub || flags.help || sub === 'help') {
    console.log(TENANT_HELP);
    return 0;
  }
  if (sub === 'provision') return provision(flags, deps);
  const task = TASKS[sub];
  if (!task) {
    console.error(`✖ subcomando desconhecido: tenant ${sub}\n\n${TENANT_HELP}`);
    return 1;
  }
  return pending(`tenant ${sub}`, task);
}
