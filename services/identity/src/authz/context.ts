import type { Kysely } from 'kysely';
import type { AuthzContext, RoleGrant } from '@koovela/platform-authz';
import { binToUuid, uuidToBin, type ActorContext } from '@koovela/platform-tenancy';
import { jsonList, type IdentityDb } from '../db.ts';

/**
 * Contexto de autorização de um ator (spec 003, T043; data-model.md `tenant_membership.*`,
 * `platform_admin_profile.*`, `support_session.*`), pedido pelo gateway e guardado em cache por ele:
 *   - consumidor → papel `consumer`;
 *   - equipe → vínculos ativos da pessoa no tenant ativo da credencial (papéis somados), com filiais
 *     e permissões concedidas; `version` = soma das versões dos vínculos (muda a cada alteração);
 *   - Gestão → o perfil ativo, sem tenant;
 *   - suporte → o perfil do agente, no tenant da sessão, com `support_session` enquanto aberta.
 */
export interface AuthzContextView extends AuthzContext {
  readonly version: number;
}

const list = jsonList;

export async function authzContextOf(db: Kysely<IdentityDb>, actor: ActorContext, now = new Date()): Promise<AuthzContextView> {
  if (actor.kind === 'consumer') return { subject_id: actor.subject_id, roles: [{ role: 'consumer' }], version: 0 };

  if (actor.kind === 'support') {
    const s = await db
      .selectFrom('identity_support_session as s')
      .innerJoin('identity_platform_admin_profile as p', 'p.account_id', 's.agent_account_id')
      .select(['s.agent_account_id', 's.tenant_id', 's.expires_at', 's.ended_at', 's.read_only', 'p.profile', 'p.state'])
      .where('s.support_session_id', '=', uuidToBin(actor.subject_id))
      .executeTakeFirst();
    const open = s && !s.ended_at && s.expires_at.getTime() > now.getTime() && s.state === 'active' && (s.profile === 'support' || s.profile === 'sre');
    return {
      subject_id: s ? binToUuid(s.agent_account_id) : actor.subject_id,
      tenant_id: s ? binToUuid(s.tenant_id) : undefined,
      support_session: Boolean(open),
      read_only: Boolean(s?.read_only),
      roles: open && s ? [{ role: s.profile }] : [],
      version: 0,
    };
  }

  if (actor.kind === 'platform_admin') {
    const p = await db.selectFrom('identity_platform_admin_profile').select(['profile', 'state']).where('account_id', '=', uuidToBin(actor.subject_id)).executeTakeFirst();
    return { subject_id: actor.subject_id, roles: p?.state === 'active' ? [{ role: p.profile }] : [], version: 0 };
  }

  // Equipe: a conta aponta para a pessoa; os vínculos são da pessoa no tenant ativo.
  const acc = await db.selectFrom('identity_staff_account').select(['person_id', 'state']).where('account_id', '=', uuidToBin(actor.subject_id)).executeTakeFirst();
  if (!acc || acc.state !== 'active') return { subject_id: actor.subject_id, tenant_id: actor.tenant_id, roles: [], version: 0 };
  // Sem tenant ativo (sem vínculo, ou antes de escolher): só o papel técnico `staff_no_tenant`
  // (correção de 2026-11-29, REQ-IDN-083): próprias sessões, troca de tenant e onboarding da 005.
  if (!actor.tenant_id) return { subject_id: binToUuid(acc.person_id), roles: [{ role: 'staff_no_tenant' }], version: 0 };
  const rows = await db
    .selectFrom('identity_tenant_membership')
    .select(['role', 'branch_scope', 'grants', 'version'])
    .where('person_id', '=', acc.person_id)
    .where('tenant_id', '=', uuidToBin(actor.tenant_id))
    .where('state', '=', 'active')
    .execute();
  const roles: RoleGrant[] = rows.map((r) => ({ role: r.role, tenant_id: actor.tenant_id, branch_scope: list(r.branch_scope), grants: list(r.grants) ?? [] }));
  return { subject_id: binToUuid(acc.person_id), tenant_id: actor.tenant_id, roles, version: rows.reduce((n, r) => n + Number(r.version), 0) };
}
