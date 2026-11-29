import type { ActionRule, Cell, Matrix, Role } from './matrix.ts';
import { PLATFORM_ROLES } from './matrix.ts';

/**
 * Decisão de acesso a partir da matriz (spec 003, T042; REQ-IDN-050..056, 063):
 *   - `public` → permitido para todos; `internal` → só credencial de serviço (nunca papel);
 *   - ação ausente da matriz ou com `pending` → negada;
 *   - papéis se somam: basta um papel permitir (REQ-IDN-052);
 *   - recurso de outro tenant, ou de filial fora do alcance de todos os papéis → `not_found` (404);
 *     recurso visível sem permissão → `forbidden` (403) (REQ-IDN-056);
 *   - papéis da Gestão não alcançam dado de tenant fora de sessão de suporte (REQ-IDN-055), exceto as
 *     células `allow` de escopo `platform` e as de dado financeiro, que o back-office expõe;
 *   - em sessão de suporte, só células `allow_in_support_session` e leituras liberadas valem; nada de
 *     anotação, recebedor, estorno, papéis ou segundo fator (REQ-IDN-063).
 */
export interface RoleGrant {
  readonly role: Role;
  /** Tenant do vínculo (papéis de tenant). */
  readonly tenant_id?: string | undefined;
  /** Filiais (Gerente e Recepção); `null`/ausente = rede (Proprietário) ou próprio (Colaborador). */
  readonly branch_scope?: readonly string[] | null | undefined;
  /** Permissões concedidas pelo Proprietário (data-model.md `tenant_membership.grants`). */
  readonly grants?: readonly string[] | undefined;
}

export interface AuthzContext {
  /** consumer_id, person_id ou account_id: dono do dado "próprio". */
  readonly subject_id: string;
  /** Tenant ativo da credencial (equipe e suporte). */
  readonly tenant_id?: string | undefined;
  readonly roles: readonly RoleGrant[];
  /** Dentro de sessão de suporte aberta no tenant ativo. */
  readonly support_session?: boolean | undefined;
  /** Sessão de suporte em tenant suspenso: só leitura (a borda nega escrita). */
  readonly read_only?: boolean | undefined;
}

export interface Resource {
  readonly tenant_id?: string | undefined;
  readonly branch_id?: string | undefined;
  /** Dono do dado (consumidor, colaborador ou a própria conta). */
  readonly owner_id?: string | undefined;
}

export type Decision = 'allow' | 'forbidden' | 'not_found';

const isPlatform = (r: Role) => PLATFORM_ROLES.includes(r);

function cellAllows(rule: ActionRule, cell: Cell | undefined, g: RoleGrant, ctx: AuthzContext, res: Resource): boolean {
  if (!cell || cell === 'deny') return false;
  if (cell === 'allow_in_support_session') return Boolean(ctx.support_session);
  const inBranch = () => !g.branch_scope || res.branch_id === undefined || g.branch_scope.includes(res.branch_id);
  const own = () => res.owner_id === undefined || res.owner_id === ctx.subject_id;
  if (cell === 'allow') return g.branch_scope ? inBranch() : true;
  if (cell === 'allow_scoped') {
    if (rule.scope === 'self' || !g.branch_scope) return own();
    return inBranch();
  }
  return Boolean(g.grants?.includes(cell.allow_if_granted)) && inBranch();
}

/** Algum papel da credencial alcança o recurso (mesmo tenant e filial dentro do escopo)? */
function visible(rule: ActionRule, ctx: AuthzContext, res: Resource): boolean {
  if (res.tenant_id === undefined) return true;
  // Gestão: só na sessão de suporte, ou com célula `allow` explícita (financeiro pelo back-office).
  if (ctx.roles.some((g) => isPlatform(g.role) && rule.cells[g.role] === 'allow')) return true;
  if (ctx.tenant_id !== res.tenant_id) return false;
  return ctx.roles.some((g) => (isPlatform(g.role) ? Boolean(ctx.support_session) : !g.branch_scope || res.branch_id === undefined || g.branch_scope.includes(res.branch_id)));
}

export function can(matrix: Matrix, ctx: AuthzContext | undefined, action: string, res: Resource = {}): Decision {
  const rule = matrix.actions[action];
  if (!rule || rule.pending) return 'forbidden';
  if (rule.scope === 'public') return 'allow';
  if (rule.scope === 'internal' || !ctx) return 'forbidden';
  if (!visible(rule, ctx, res)) return 'not_found';
  for (const g of ctx.roles) {
    if (g.tenant_id && res.tenant_id && g.tenant_id !== res.tenant_id) continue;
    if (isPlatform(g.role) && res.tenant_id !== undefined) {
      // Gestão em dado de tenant: só na sessão de suporte (células `allow_in_support_session`) ou
      // nas células `allow` explícitas (financeiro pelo back-office).
      const cell = rule.cells[g.role];
      if (cell === 'allow_in_support_session' ? ctx.support_session : cell === 'allow') return 'allow';
      continue;
    }
    if (cellAllows(rule, rule.cells[g.role], g, ctx, res)) return 'allow';
  }
  return 'forbidden';
}

/** Ação existe, exige reautenticação recente ou gera registro privilegiado. */
export const ruleOf = (matrix: Matrix, action: string): ActionRule | undefined => matrix.actions[action];

/**
 * Partes da chave do contexto de autorização no Redis (`globalKey(...authzCacheParts(...))`), a
 * mesma no gateway (que guarda) e no `identity` (que apaga quando um vínculo muda).
 */
export const authzCacheParts = (kind: string, subjectId: string, tenantId?: string, supportSessionId?: string): string[] => ['authz', kind, subjectId, tenantId ?? '-', supportSessionId ?? '-'];
