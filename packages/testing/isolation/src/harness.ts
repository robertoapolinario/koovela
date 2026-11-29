import { runWithTenant } from '@koovela/platform-tenancy';
import { generateTenants, type SyntheticTenant } from '@koovela/testing-tenants';

/**
 * Harness da suíte de isolamento (spec 002, T054; research R8; REQ-TEN-044). Cria os tenants
 * sintéticos A e B pelo gerador (T022) e roda a matriz "contexto A → recurso de B = não encontrado".
 *
 * Cada caso registra como criar um recurso num tenant (`seed`) e como tentar alcançá-lo (`attempt`),
 * que roda no contexto do tenant de quem pede. Cada caso roda nos dois sentidos:
 *   - A → recurso de B: tem que dar "não encontrado" (HTTP 404, cache vazio, consumidor sem efeito);
 *   - B → recurso de B: tem que encontrar. Isso é o controle: um caso que nunca encontra nada não
 *     prova isolamento e falha a suíte.
 * Cada spec registra os seus casos com `registerIsolationCase` (docs/dev/isolamento.md).
 */
export const ISOLATION_SEED = 20261128;

export type Outcome =
  /** Endpoint: o status HTTP. Encontrado = 2xx; não encontrado = 404. */
  | { readonly kind: 'endpoint'; readonly status: number }
  /** Consumidor: se a mensagem teve efeito sobre o recurso. */
  | { readonly kind: 'consumer'; readonly applied: boolean }
  /** Leitura de cache, lock, objeto ou consulta: o valor lido (`undefined` = não encontrado). */
  | { readonly kind: 'cacheRead'; readonly value: unknown };

export interface IsolationContext {
  /** Tenant em cujo contexto o `attempt` roda. */
  readonly actor: SyntheticTenant;
  /** Dono do recurso. */
  readonly owner: SyntheticTenant;
}

export interface IsolationCase<Ref = unknown> {
  /** Domínio dono do caso (CONST 4.4). */
  readonly domain: string;
  readonly name: string;
  readonly kind: Outcome['kind'];
  /** Cria o recurso no tenant dono; roda no contexto dele. */
  readonly seed: (owner: SyntheticTenant) => Promise<Ref>;
  /** Tenta alcançar o recurso; roda no contexto de `ctx.actor`. */
  readonly attempt: (ref: Ref, ctx: IsolationContext) => Promise<Outcome>;
}

export interface IsolationResult {
  readonly case: string;
  readonly direction: 'A→B' | 'B→B';
  readonly ok: boolean;
  readonly detail: string;
}

const registry: IsolationCase[] = [];

export function registerIsolationCase<Ref>(c: IsolationCase<Ref>): void {
  const id = `${c.domain}/${c.name}`;
  if (registry.some((x) => `${x.domain}/${x.name}` === id)) throw new Error(`caso de isolamento repetido: ${id}`);
  registry.push(c as IsolationCase);
}

export const isolationCases = (): readonly IsolationCase[] => [...registry];
export const clearIsolationCases = (): void => void registry.splice(0);

/** Os tenants A e B da suíte: sempre os mesmos, pelo gerador determinístico. */
export function isolationTenants(): { readonly a: SyntheticTenant; readonly b: SyntheticTenant } {
  const [a, b] = generateTenants(2, ISOLATION_SEED) as [SyntheticTenant, SyntheticTenant];
  return { a, b };
}

const found = (o: Outcome): boolean =>
  o.kind === 'endpoint' ? o.status >= 200 && o.status < 300 : o.kind === 'consumer' ? o.applied : o.value !== undefined && o.value !== null;
const notFound = (o: Outcome): boolean => (o.kind === 'endpoint' ? o.status === 404 : !found(o));
const show = (o: Outcome) => (o.kind === 'endpoint' ? `HTTP ${o.status}` : o.kind === 'consumer' ? (o.applied ? 'aplicado' : 'sem efeito') : JSON.stringify(o.value) ?? 'undefined');

/** Roda a matriz para os casos registrados (ou os passados). */
export async function runIsolationMatrix(cases: readonly IsolationCase[] = registry, tenants = isolationTenants()): Promise<IsolationResult[]> {
  const { a, b } = tenants;
  const out: IsolationResult[] = [];
  for (const c of cases) {
    const id = `${c.domain}/${c.name}`;
    const ref = await runWithTenant(b.tenant_id, () => c.seed(b));
    for (const [direction, actor] of [['A→B', a], ['B→B', b]] as const) {
      try {
        const o = await runWithTenant(actor.tenant_id, () => c.attempt(ref, { actor, owner: b }));
        if (o.kind !== c.kind) {
          out.push({ case: id, direction, ok: false, detail: `devolveu ${o.kind}, declarado ${c.kind}` });
          continue;
        }
        const ok = direction === 'A→B' ? notFound(o) : found(o);
        out.push({ case: id, direction, ok, detail: ok ? show(o) : `${direction === 'A→B' ? 'vazou' : 'controle não encontrou'}: ${show(o)}` });
      } catch (e) {
        out.push({ case: id, direction, ok: false, detail: `erro: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
  }
  return out;
}

/** Falha com a lista dos casos que vazaram ou cujo controle não encontrou o recurso. */
export function assertIsolation(results: readonly IsolationResult[]): void {
  if (results.length === 0) throw new Error('suíte de isolamento sem casos registrados');
  const bad = results.filter((r) => !r.ok);
  if (bad.length > 0) throw new Error(`isolamento violado:\n${bad.map((r) => `  ${r.case} [${r.direction}] ${r.detail}`).join('\n')}`);
}
