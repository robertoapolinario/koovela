import type { TenantOps } from '@koovela/svc-tenancy';
import { generateTenants, SYNTHETIC_TENANTS } from '@koovela/testing-tenants';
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
  transition <tenant_id> --to <active|suspended|archived> --reason <motivo> [--code <reason_code>] [--key <idempotência>]
                                 muda o estado do tenant; motivo sem dado pessoal
  list                           lista os tenants, o estado e a versão por domínio
  seed --count <N>               garante os N primeiros tenants sintéticos determinísticos, active
                                 (3 no local e no CI, 50 em staging; recusado em produção)
  restore <tenant_id> --point <instante>
                                 restaura um tenant num espaço separado (US7, T079)
  restore approve <restore_id> --justification <texto>
                                 aprova a troca pelo espaço restaurado (US7, T079)
  verify                         confere estrutura e grants de todos os tenants (T081)

Estados: provisioning, active, migration_pending, suspended, archived, provisioning_failed.`;

const TASKS: Record<string, string> = {
  restore: 'T079',
  verify: 'T081',
};

export interface TenantDeps {
  readonly call: CallCore;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** Espera máxima por active/provisioning_failed (REQ-TEN-020: p95 < 2 min). */
  readonly timeoutMs: number;
  /** `seed` e `list`, no próprio processo com a credencial do executor (como o `migrate`). */
  readonly openOps?: () => Promise<TenantOps>;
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

const TRANSITION_TARGETS = new Set(['active', 'suspended', 'archived']);
const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** `tenant transition` (T062): transição explícita pela API interna (transitionTenant). */
async function transitionCmd(positional: readonly string[], flags: Readonly<Record<string, string | true>>, deps: TenantDeps): Promise<number> {
  const tenantId = positional[1];
  const to = flags.to;
  const reason = flags.reason;
  if (!tenantId || !UUID7.test(tenantId) || typeof to !== 'string' || typeof reason !== 'string') {
    console.error('✖ tenant transition exige <tenant_id> (UUIDv7), --to <active|suspended|archived> e --reason <motivo>');
    return 1;
  }
  if (!TRANSITION_TARGETS.has(to)) {
    console.error(`✖ --to ${to}: só active, suspended ou archived (as demais transições são do sistema)`);
    return 1;
  }
  const operator = typeof flags.operator === 'string' ? flags.operator : process.env.KOOVELA_OPERATOR;
  try {
    const t = await deps.call<Tenant>({
      method: 'POST',
      path: `/v1/internal/tenancy/tenants/${tenantId}/transitions`,
      body: { to_state: to, reason, ...(typeof flags.code === 'string' ? { reason_code: flags.code } : {}) },
      idempotencyKey: typeof flags.key === 'string' ? flags.key : `transition:${tenantId}:${to}:${deps.now()}`,
      ...(operator ? { operator } : {}),
    });
    console.log(`✔ ${tenantId} ${t.state}${t.state_reason ? ` (${t.state_reason})` : ''}`);
    return 0;
  } catch (e) {
    console.error(`✖ ${e instanceof CoreError ? e.message : String(e)}`);
    return 1;
  }
}

const openOpsDefault = async (): Promise<TenantOps> => (await import('@koovela/svc-tenancy')).openTenantOps();

async function withOps(deps: TenantDeps, fn: (ops: TenantOps) => Promise<number>): Promise<number> {
  let ops: TenantOps;
  try {
    ops = await (deps.openOps ?? openOpsDefault)();
  } catch (e) {
    console.error(`✖ ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  try {
    return await fn(ops);
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    console.error(`✖ ${typeof code === 'string' ? `${code}: ` : ''}${e instanceof Error ? e.message : String(e)}`);
    return 1;
  } finally {
    await ops.close();
  }
}

/** `tenant seed --count N` (T067; REQ-TEN-060). */
async function seed(flags: Readonly<Record<string, string | true>>, deps: TenantDeps): Promise<number> {
  const raw = flags.count ?? String(SYNTHETIC_TENANTS.local);
  if (typeof raw !== 'string' || !/^[1-9]\d{0,3}$/.test(raw)) {
    console.error('✖ --count exige um número de 1 a 9999');
    return 1;
  }
  const operator = (typeof flags.operator === 'string' ? flags.operator : process.env.KOOVELA_OPERATOR) ?? 'cli';
  const ids = generateTenants(Number(raw)).map((t) => t.tenant_id);
  return withOps(deps, async (ops) => {
    const r = await ops.seed(ids, operator);
    const line = `${r.created.length} criado(s), ${r.existing.length} já existia(m), ${r.failed.length} com falha (de ${ids.length})`;
    if (r.failed.length > 0) {
      console.error(`✖ ${line}: ${r.failed.join(', ')}`);
      return 1;
    }
    console.log(`✔ ${line}`);
    return 0;
  });
}

/** `tenant list` (T067). */
async function list(deps: TenantDeps): Promise<number> {
  return withOps(deps, async (ops) => {
    const items = await ops.list();
    for (const t of items) {
      const versions = Object.entries(t.domain_versions).map(([d, v]) => `${d}@${v}`).join(', ') || '—';
      console.log(`${t.tenant_id}  ${t.state.padEnd(19)} ${(t.state_reason ?? '').padEnd(16)} ${t.synthetic ? 'sintético' : '         '}  ${versions}`);
    }
    console.log(`${items.length} tenant(s)`);
    return 0;
  });
}

export async function tenantCommand(argv: readonly string[], deps: TenantDeps = defaults): Promise<number> {
  const { positional, flags } = parseArgs(argv);
  const sub = positional[0];
  if (!sub || flags.help || sub === 'help') {
    console.log(TENANT_HELP);
    return 0;
  }
  if (sub === 'provision') return provision(flags, deps);
  if (sub === 'transition') return transitionCmd(positional, flags, deps);
  if (sub === 'seed') return seed(flags, deps);
  if (sub === 'list') return list(deps);
  const task = TASKS[sub];
  if (!task) {
    console.error(`✖ subcomando desconhecido: tenant ${sub}\n\n${TENANT_HELP}`);
    return 1;
  }
  return pending(`tenant ${sub}`, task);
}
