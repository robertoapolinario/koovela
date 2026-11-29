import type { Kysely, Transaction } from 'kysely';
import { authzCacheParts } from '@koovela/platform-authz';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, globalKey, uuidToBin } from '@koovela/platform-tenancy';
import { requestNoticeIn } from '../consumer/email-worker.ts';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';
import { publish } from '../events.ts';
import { issueSessionIn } from '../sessions/issue.ts';
import { markRevoked, revokeSessionsIn, type RevocationList } from '../sessions/revoke.ts';
import type { SigningKey } from '../sessions/tokens.ts';
import { recordSupportSession } from '../metrics.ts';
import { recordIdentityAudit, type IdentityAudit } from '../audit.ts';

/**
 * Sessão de suporte (impersonation) (spec 003, T072; research R8; REQ-IDN-060..064; data-model.md
 * `support_session.*`):
 *   - abre só Suporte ou SRE ativos e com segundo fator, num tenant, com justificativa de 20+
 *     caracteres (sem e-mail nem documento), 30 min por padrão e no máximo 60, sem renovação;
 *   - emite a credencial `kind = support` com `tid` e `ss_id`, que vale só até o fim da sessão;
 *   - tenant suspenso → a sessão é só leitura (`read_only`);
 *   - o Proprietário recebe e-mail na abertura, vê a faixa de aviso e a lista com as ações e pode
 *     encerrar; o atendente também encerra; o `workers` expira as vencidas. Ao terminar, as
 *     credenciais da sessão caem na hora (lista de revogação) e o cache de autorização é apagado.
 * Não existe sessão de suporte em conta de consumidor (REQ-IDN-064): a sessão é sempre de um tenant.
 */
export const DEFAULT_MINUTES = 30;
export const MAX_MINUTES = 60;

export interface SupportDeps {
  readonly db: Kysely<IdentityDb>;
  readonly crypto: IdentityCrypto;
  readonly key: SigningKey;
  readonly revoked: RevocationList;
  readonly dropCache?: (keys: string[]) => Promise<unknown>;
  readonly now?: () => Date;
}

const PII = /[^\s@]+@[^\s@]+\.[^\s@]+|\d{3}\.?\d{3}\.?\d{3}-?\d{2}|\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/;

export async function openSupportSession(
  deps: SupportDeps,
  input: { readonly agentAccountId: string; readonly tenantId: string; readonly justification: string; readonly ticketRef?: string | undefined; readonly durationMinutes?: number | undefined; readonly scope?: 'read' | 'read_write' | undefined; readonly audit?: IdentityAudit | undefined },
) {
  const now = deps.now?.() ?? new Date();
  const justification = input.justification.trim();
  if (justification.length < 20 || justification.length > 500) throw new AppError('identity.justification_too_short', 422);
  if (PII.test(justification)) throw new AppError('identity.justification_pii', 422);
  const minutes = input.durationMinutes ?? DEFAULT_MINUTES;
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > MAX_MINUTES) throw new AppError('platform.validation', 400);
  return deps.db.transaction().execute(async (trx) => {
    const agent = uuidToBin(input.agentAccountId);
    const a = await trx
      .selectFrom('identity_staff_account as a')
      .innerJoin('identity_platform_admin_profile as p', 'p.account_id', 'a.account_id')
      .select(['a.state', 'a.mfa_enrolled_at', 'p.profile', 'p.state as profile_state'])
      .where('a.account_id', '=', agent)
      .executeTakeFirst();
    if (!a || a.state !== 'active' || a.profile_state !== 'active' || !a.mfa_enrolled_at || (a.profile !== 'support' && a.profile !== 'sre')) throw new AppError('authz.forbidden', 403);
    const tenant = uuidToBin(input.tenantId);
    // Só leitura: escolha do atendente (G05, padrão) ou tenant suspenso.
    const suspended = Boolean(await trx.selectFrom('identity_suspended_tenant').select('tenant_id').where('tenant_id', '=', tenant).executeTakeFirst());
    const readOnly = suspended || (input.scope ?? 'read') === 'read';
    const id = newId();
    const expires = new Date(now.getTime() + minutes * 60_000);
    await trx
      .insertInto('identity_support_session')
      .values({ support_session_id: uuidToBin(id), agent_account_id: agent, tenant_id: tenant, justification, ticket_ref: input.ticketRef?.slice(0, 64) ?? null, started_at: now, expires_at: expires, ended_at: null, end_reason: null, read_only: readOnly })
      .execute();
    const session = await issueSessionIn(trx, deps.key, { subjectKind: 'support', subjectId: id, surface: 'admin_web', activeTenantId: input.tenantId, supportSessionId: id, mfaAt: now, now });
    // E-mail a cada Proprietário do tenant (REQ-IDN-062).
    const owners = await trx
      .selectFrom('identity_tenant_membership as m')
      .innerJoin('identity_staff_account as s', 's.person_id', 'm.person_id')
      .select('s.email')
      .where('m.tenant_id', '=', tenant)
      .where('m.role', '=', 'owner')
      .where('m.state', '=', 'active')
      .where('s.state', '=', 'active')
      .execute();
    for (const o of owners) await requestNoticeIn(trx, deps.crypto, { template: 'support_opened', to: deps.crypto.open('identity_staff_account.email', o.email), details: `${expires.toISOString()}|${justification}` });
    recordSupportSession('opened');
    await recordIdentityAudit(trx, input.audit, { action: 'support_session.open', tenantId: input.tenantId, target: { type: 'support_session', id }, profile: a.profile === 'sre' ? 'sre' : 'support', details: { read_only: readOnly, minutes } });
    await publish(trx, 'identity.support_session.opened.v1', { support_session_id: id, agent_account_id: input.agentAccountId, expires_at: expires.toISOString(), read_only: readOnly }, { correlationId: newId(), tenantId: input.tenantId, actor: { type: 'user', id: input.agentAccountId } });
    return { ...session, support_session_id: id, expires_at: expires.toISOString(), read_only: readOnly, access_expires_at: new Date(now.getTime() + session.expires_in * 1000).toISOString() };
  });
}

type EndReason = 'expired' | 'agent' | 'tenant' | 'tenant_suspended';

/** Encerra (na transação) e devolve as sessões de credencial a revogar. */
async function endIn(trx: Transaction<IdentityDb>, ids: readonly Buffer[], reason: EndReason, now: Date): Promise<{ revoked: string[]; ended: { id: string; tenant: string }[] }> {
  if (ids.length === 0) return { revoked: [], ended: [] };
  const open = await trx.selectFrom('identity_support_session').select(['support_session_id', 'tenant_id']).where('support_session_id', 'in', [...ids]).where('ended_at', 'is', null).forUpdate().execute();
  if (open.length === 0) return { revoked: [], ended: [] };
  const sids = open.map((o) => o.support_session_id);
  await trx.updateTable('identity_support_session').set({ ended_at: now, end_reason: reason }).where('support_session_id', 'in', sids).execute();
  const creds = await trx.selectFrom('identity_session').select('session_id').where('subject_kind', '=', 'support').where('subject_id', 'in', sids).where('revoked_at', 'is', null).execute();
  const revoked = await revokeSessionsIn(trx, creds.map((c) => c.session_id), reason === 'tenant' ? 'owner' : 'user', { correlationId: newId(), now });
  recordSupportSession('closed', open.length);
  for (const o of open) await publish(trx, 'identity.support_session.closed.v1', { support_session_id: binToUuid(o.support_session_id), end_reason: reason }, { correlationId: newId(), tenantId: binToUuid(o.tenant_id) });
  return { revoked, ended: open.map((o) => ({ id: binToUuid(o.support_session_id), tenant: binToUuid(o.tenant_id) })) };
}

async function after(deps: SupportDeps, r: { revoked: string[]; ended: { id: string; tenant: string }[] }) {
  await markRevoked(deps.revoked, r.revoked);
  await deps.dropCache?.(r.ended.map((e) => globalKey(...authzCacheParts('support', e.id, e.tenant, e.id))));
}

/** O Proprietário encerra uma sessão do próprio tenant (outra → 404). */
export async function endByTenant(deps: SupportDeps, input: { readonly tenantId: string; readonly supportSessionId: string; readonly audit?: IdentityAudit | undefined }): Promise<void> {
  const now = deps.now?.() ?? new Date();
  if (!/^[0-9a-f-]{36}$/i.test(input.supportSessionId)) throw new AppError('platform.not_found', 404);
  const r = await deps.db.transaction().execute(async (trx) => {
    const s = await trx.selectFrom('identity_support_session').select(['support_session_id', 'ended_at']).where('support_session_id', '=', uuidToBin(input.supportSessionId)).where('tenant_id', '=', uuidToBin(input.tenantId)).executeTakeFirst();
    if (!s) throw new AppError('platform.not_found', 404);
    await recordIdentityAudit(trx, input.audit, { action: 'support_session.end_by_tenant', tenantId: input.tenantId, target: { type: 'support_session', id: input.supportSessionId } });
    return endIn(trx, [s.support_session_id], 'tenant', now);
  });
  await after(deps, r);
}

/** O atendente encerra a própria sessão. */
export async function endByAgent(deps: SupportDeps, input: { readonly agentAccountId: string; readonly supportSessionId: string; readonly audit?: IdentityAudit | undefined }): Promise<void> {
  const now = deps.now?.() ?? new Date();
  if (!/^[0-9a-f-]{36}$/i.test(input.supportSessionId)) throw new AppError('platform.not_found', 404);
  const r = await deps.db.transaction().execute(async (trx) => {
    const s = await trx.selectFrom('identity_support_session').select(['support_session_id', 'tenant_id']).where('support_session_id', '=', uuidToBin(input.supportSessionId)).where('agent_account_id', '=', uuidToBin(input.agentAccountId)).executeTakeFirst();
    if (!s) throw new AppError('platform.not_found', 404);
    await recordIdentityAudit(trx, input.audit, { action: 'support_session.end_by_agent', tenantId: binToUuid(s.tenant_id), target: { type: 'support_session', id: input.supportSessionId } });
    return endIn(trx, [s.support_session_id], 'agent', now);
  });
  await after(deps, r);
}

/** Tarefa do `workers`: encerra as vencidas (`expired`). */
export async function expireSupportSessions(deps: SupportDeps): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const r = await deps.db.transaction().execute(async (trx) => {
    const due = await trx.selectFrom('identity_support_session').select('support_session_id').where('ended_at', 'is', null).where('expires_at', '<=', now).limit(500).execute();
    return endIn(trx, due.map((d) => d.support_session_id), 'expired', now);
  });
  await after(deps, r);
  return r.ended.length;
}

/** Eventos do tenancy: suspenso → sessões abertas viram só leitura; reativado → volta ao normal. */
export async function onTenantState(db: Kysely<IdentityDb>, tenantId: string, state: 'suspended' | 'active', now = new Date()): Promise<void> {
  const t = uuidToBin(tenantId);
  await db.transaction().execute(async (trx) => {
    if (state === 'suspended') {
      await trx.insertInto('identity_suspended_tenant').values({ tenant_id: t, since: now }).onDuplicateKeyUpdate({ since: now }).execute();
      await trx.updateTable('identity_support_session').set({ read_only: true }).where('tenant_id', '=', t).where('ended_at', 'is', null).execute();
    } else {
      await trx.deleteFrom('identity_suspended_tenant').where('tenant_id', '=', t).execute();
      await trx.updateTable('identity_support_session').set({ read_only: false }).where('tenant_id', '=', t).where('ended_at', 'is', null).execute();
    }
  });
}

export interface SupportSessionView {
  readonly support_session_id: string;
  readonly agent_name: string;
  readonly justification: string;
  readonly ticket_ref: string | null;
  readonly started_at: string;
  readonly expires_at: string;
  readonly ended_at: string | null;
  readonly end_reason: EndReason | null;
  readonly read_only: boolean;
  readonly actions: { action: string; result: string; occurred_at: string }[];
}

export async function listForTenant(deps: Pick<SupportDeps, 'db' | 'crypto'>, tenantId: string, opts: { readonly activeOnly?: boolean; readonly now?: Date } = {}): Promise<SupportSessionView[]> {
  const now = opts.now ?? new Date();
  let q = deps.db
    .selectFrom('identity_support_session as s')
    .innerJoin('identity_staff_account as a', 'a.account_id', 's.agent_account_id')
    .innerJoin('identity_person as p', 'p.person_id', 'a.person_id')
    .select(['s.support_session_id', 's.justification', 's.ticket_ref', 's.started_at', 's.expires_at', 's.ended_at', 's.end_reason', 's.read_only', 'p.display_name'])
    .where('s.tenant_id', '=', uuidToBin(tenantId))
    .orderBy('s.started_at', 'desc')
    .limit(100);
  if (opts.activeOnly) q = q.where('s.ended_at', 'is', null).where('s.expires_at', '>', now);
  const rows = await q.execute();
  const ids = rows.map((r) => r.support_session_id);
  const actions = ids.length
    ? await deps.db.selectFrom('identity_privileged_action_log').select(['support_session_id', 'action', 'result', 'occurred_at']).where('support_session_id', 'in', ids).orderBy('occurred_at').execute()
    : [];
  return rows.map((r) => ({
    support_session_id: binToUuid(r.support_session_id),
    agent_name: deps.crypto.open('identity_person.display_name', r.display_name),
    justification: r.justification,
    ticket_ref: r.ticket_ref,
    started_at: r.started_at.toISOString(),
    expires_at: r.expires_at.toISOString(),
    ended_at: r.ended_at?.toISOString() ?? null,
    end_reason: r.end_reason,
    read_only: Boolean(r.read_only),
    actions: actions.filter((x) => x.support_session_id?.equals(r.support_session_id)).map((x) => ({ action: x.action, result: x.result, occurred_at: x.occurred_at.toISOString() })),
  }));
}

export async function listForAgent(deps: Pick<SupportDeps, 'db' | 'crypto'>, agentAccountId: string): Promise<(SupportSessionView & { tenant_id: string })[]> {
  const rows = await deps.db.selectFrom('identity_support_session').select(['support_session_id', 'tenant_id']).where('agent_account_id', '=', uuidToBin(agentAccountId)).orderBy('started_at', 'desc').limit(50).execute();
  const out: (SupportSessionView & { tenant_id: string })[] = [];
  for (const tenant of new Set(rows.map((r) => binToUuid(r.tenant_id)))) {
    const views = await listForTenant(deps, tenant);
    for (const v of views) if (rows.some((r) => binToUuid(r.support_session_id) === v.support_session_id)) out.push({ ...v, tenant_id: tenant });
  }
  return out.sort((a, b) => b.started_at.localeCompare(a.started_at));
}
