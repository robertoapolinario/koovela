import type { Kysely, Transaction } from 'kysely';
import { authzCacheParts } from '@koovela/platform-authz';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, globalKey, uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityCrypto } from '../crypto.ts';
import { jsonList, type IdentityDb, type TenantRole } from '../db.ts';
import { publish } from '../events.ts';
import { markRevoked, revokeSessionsIn, type RevocationList } from '../sessions/revoke.ts';
import { recordIdentityAudit, type IdentityAudit } from '../audit.ts';

/**
 * Vínculos da equipe (spec 003, T053; REQ-IDN-024/025/032; data-model.md `tenant_membership.*`;
 * research R10): papel, filiais e permissões concedidas por tenant. Toda mudança incrementa
 * `version`, publica o evento e apaga o cache de autorização do gateway (vale na próxima
 * requisição). Remover o último Proprietário é recusado na mesma transação (`FOR UPDATE` nos
 * Proprietários do tenant). Remoção e "encerrar sessões" derrubam as sessões do membro no tenant
 * (lista de revogação: em até 1 minuto, na prática na próxima requisição).
 */
export interface TeamDeps {
  readonly db: Kysely<IdentityDb>;
  readonly crypto: IdentityCrypto;
  readonly revoked: RevocationList;
  /** Apaga chaves de cache (o Redis compartilhado com o gateway). */
  readonly dropCache?: (keys: string[]) => Promise<unknown>;
  readonly now?: () => Date;
}

export const GRANTABLE = ['manager.billing.view', 'manager.loyalty.configure', 'manager.care_note.read'] as const;
const notFound = () => new AppError('platform.not_found', 404);

async function membershipIn(trx: Transaction<IdentityDb>, tenantId: string, membershipId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(membershipId)) throw notFound();
  const m = await trx.selectFrom('identity_tenant_membership').selectAll().where('membership_id', '=', uuidToBin(membershipId)).where('tenant_id', '=', uuidToBin(tenantId)).forUpdate().executeTakeFirst();
  if (!m || m.state !== 'active') throw notFound();
  return m;
}

/** O tenant continua com pelo menos um Proprietário se `excluding` deixar de ser (REQ-IDN-025). */
async function assertAnotherOwner(trx: Transaction<IdentityDb>, tenantId: Buffer, excluding: Buffer): Promise<void> {
  const owners = await trx.selectFrom('identity_tenant_membership').select('membership_id').where('tenant_id', '=', tenantId).where('role', '=', 'owner').where('state', '=', 'active').forUpdate().execute();
  if (!owners.some((o) => !o.membership_id.equals(excluding))) throw new AppError('identity.last_owner', 409);
}

async function accountsOf(trx: Transaction<IdentityDb> | Kysely<IdentityDb>, personId: Buffer): Promise<Buffer[]> {
  return (await trx.selectFrom('identity_staff_account').select('account_id').where('person_id', '=', personId).execute()).map((a) => a.account_id);
}

async function sessionsInTenant(trx: Transaction<IdentityDb>, personId: Buffer, tenantId: Buffer): Promise<Buffer[]> {
  const accounts = await accountsOf(trx, personId);
  if (accounts.length === 0) return [];
  const rows = await trx.selectFrom('identity_session').select('session_id').where('subject_kind', '=', 'staff').where('subject_id', 'in', accounts).where('active_tenant_id', '=', tenantId).where('revoked_at', 'is', null).execute();
  return rows.map((r) => r.session_id);
}

async function dropAuthzCache(deps: TeamDeps, personId: Buffer, tenantId: string): Promise<void> {
  if (!deps.dropCache) return;
  const accounts = await accountsOf(deps.db, personId);
  await deps.dropCache(accounts.map((a) => globalKey(...authzCacheParts('staff', binToUuid(a), tenantId))));
}

export interface MemberPatch {
  readonly role?: TenantRole | undefined;
  readonly branch_ids?: readonly string[] | undefined;
  readonly grants?: readonly string[] | undefined;
}

export async function updateMember(deps: TeamDeps, input: { readonly tenantId: string; readonly membershipId: string; readonly patch: MemberPatch; readonly actorAccountId: string; readonly audit?: IdentityAudit | undefined }): Promise<void> {
  const now = deps.now?.() ?? new Date();
  const m = await deps.db.transaction().execute(async (trx) => {
    await recordIdentityAudit(trx, input.audit, { action: 'team.update_role', tenantId: input.tenantId, target: { type: 'membership', id: input.membershipId }, details: { ...(input.patch.role ? { role: input.patch.role } : {}) } });
    const m = await membershipIn(trx, input.tenantId, input.membershipId);
    const role = input.patch.role ?? m.role;
    if (m.role === 'owner' && role !== 'owner') await assertAnotherOwner(trx, m.tenant_id, m.membership_id);
    if (role !== m.role) {
      const dup = await trx.selectFrom('identity_tenant_membership').select('membership_id').where('tenant_id', '=', m.tenant_id).where('person_id', '=', m.person_id).where('role', '=', role).executeTakeFirst();
      if (dup) throw new AppError('identity.role_exists', 409);
    }
    const grants = input.patch.grants?.filter((g) => (GRANTABLE as readonly string[]).includes(g));
    const scoped = role === 'manager' || role === 'receptionist';
    await trx
      .updateTable('identity_tenant_membership')
      .set({
        role,
        branch_scope: scoped ? JSON.stringify(input.patch.branch_ids ?? jsonList(m.branch_scope) ?? []) : null,
        grants: role === 'manager' ? JSON.stringify(grants ?? jsonList(m.grants) ?? []) : null,
        version: Number(m.version) + 1,
        updated_at: now,
      })
      .where('membership_id', '=', m.membership_id)
      .execute();
    await publish(trx, 'identity.staff.role_changed.v1', { membership_id: input.membershipId, person_id: binToUuid(m.person_id), role }, { correlationId: newId(), tenantId: input.tenantId, actor: { type: 'user', id: input.actorAccountId } });
    return m;
  });
  await dropAuthzCache(deps, m.person_id, input.tenantId);
}

export async function removeMember(deps: TeamDeps, input: { readonly tenantId: string; readonly membershipId: string; readonly actorAccountId: string; readonly audit?: IdentityAudit | undefined }): Promise<void> {
  const now = deps.now?.() ?? new Date();
  const out = await deps.db.transaction().execute(async (trx) => {
    await recordIdentityAudit(trx, input.audit, { action: 'team.remove', tenantId: input.tenantId, target: { type: 'membership', id: input.membershipId } });
    const m = await membershipIn(trx, input.tenantId, input.membershipId);
    if (m.role === 'owner') await assertAnotherOwner(trx, m.tenant_id, m.membership_id);
    await trx.updateTable('identity_tenant_membership').set({ state: 'removed', version: Number(m.version) + 1, updated_at: now }).where('membership_id', '=', m.membership_id).execute();
    await publish(trx, 'identity.staff.removed.v1', { membership_id: input.membershipId, person_id: binToUuid(m.person_id), role: m.role }, { correlationId: newId(), tenantId: input.tenantId, actor: { type: 'user', id: input.actorAccountId } });
    // Sem outro papel ativo no tenant, as sessões no tenant caem (REQ-IDN-032).
    const other = await trx.selectFrom('identity_tenant_membership').select('membership_id').where('tenant_id', '=', m.tenant_id).where('person_id', '=', m.person_id).where('state', '=', 'active').executeTakeFirst();
    const revoked = other ? [] : await revokeSessionsIn(trx, await sessionsInTenant(trx, m.person_id, m.tenant_id), 'role_removed', { correlationId: newId(), tenantId: input.tenantId, now });
    return { m, revoked };
  });
  await markRevoked(deps.revoked, out.revoked);
  await dropAuthzCache(deps, out.m.person_id, input.tenantId);
}

/** O Proprietário encerra as sessões de um membro no tenant sem tirar o papel (REQ-IDN-032). */
export async function revokeMemberSessions(deps: TeamDeps, input: { readonly tenantId: string; readonly membershipId: string; readonly audit?: IdentityAudit | undefined }): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const revoked = await deps.db.transaction().execute(async (trx) => {
    await recordIdentityAudit(trx, input.audit, { action: 'team.revoke_sessions', tenantId: input.tenantId, target: { type: 'membership', id: input.membershipId } });
    const m = await membershipIn(trx, input.tenantId, input.membershipId);
    return revokeSessionsIn(trx, await sessionsInTenant(trx, m.person_id, m.tenant_id), 'owner', { correlationId: newId(), tenantId: input.tenantId, now });
  });
  await markRevoked(deps.revoked, revoked);
  return revoked.length;
}

export interface TeamView {
  readonly members: { membership_id: string; person_id: string; display_name: string; role: TenantRole; branch_ids: string[]; grants: string[] }[];
  readonly invitations: { invitation_id: string; email: string; role: TenantRole; state: string; expires_at: string; accepted_by: string | null; accepted_at: string | null }[];
}

/** Equipe do tenant, com quem aceitou cada convite e quando. */
export async function listTeam(deps: Pick<TeamDeps, 'db' | 'crypto'>, tenantId: string, now = new Date()): Promise<TeamView> {
  const t = uuidToBin(tenantId);
  const members = await deps.db
    .selectFrom('identity_tenant_membership as m')
    .innerJoin('identity_person as p', 'p.person_id', 'm.person_id')
    .select(['m.membership_id', 'm.person_id', 'm.role', 'm.branch_scope', 'm.grants', 'p.display_name'])
    .where('m.tenant_id', '=', t)
    .where('m.state', '=', 'active')
    .execute();
  const invites = await deps.db
    .selectFrom('identity_invitation as i')
    .leftJoin('identity_person as p', 'p.person_id', 'i.accepted_by_person_id')
    .select(['i.invitation_id', 'i.email', 'i.role', 'i.state', 'i.expires_at', 'i.accepted_at', 'p.display_name'])
    .where('i.tenant_id', '=', t)
    .orderBy('i.created_at', 'desc')
    .execute();
  const arr = (v: unknown) => jsonList(v) ?? [];
  return {
    members: members.map((m) => ({
      membership_id: binToUuid(m.membership_id),
      person_id: binToUuid(m.person_id),
      display_name: deps.crypto.open('identity_person.display_name', m.display_name),
      role: m.role,
      branch_ids: arr(m.branch_scope),
      grants: arr(m.grants),
    })),
    invitations: invites.map((i) => ({
      invitation_id: binToUuid(i.invitation_id),
      email: deps.crypto.open('identity_invitation.email', i.email),
      role: i.role,
      state: i.state === 'pending' && i.expires_at.getTime() <= now.getTime() ? 'expired' : i.state,
      expires_at: i.expires_at.toISOString(),
      accepted_by: i.display_name ? deps.crypto.open('identity_person.display_name', i.display_name) : null,
      accepted_at: i.accepted_at?.toISOString() ?? null,
    })),
  };
}

/** Resolve apenas nomes públicos (`display_name`) para outro domínio (spec 007), nunca PII de contato. */
export async function resolvePeople(
  deps: Pick<TeamDeps, 'db' | 'crypto'>,
  personIds: readonly string[],
): Promise<{ items: { person_id: string; display_name: string }[] }> {
  const unique = [...new Set(personIds)].filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (unique.length === 0) return { items: [] };
  const rows = await deps.db
    .selectFrom('identity_person')
    .select(['person_id', 'display_name'])
    .where('person_id', 'in', unique.map(uuidToBin))
    .execute();
  return {
    items: rows.map((r) => ({
      person_id: binToUuid(r.person_id),
      display_name: deps.crypto.open('identity_person.display_name', r.display_name),
    })),
  };
}

/** Remove papel no tenant por person_id ao encerrar vínculo no workforce (idempotente; revoga sessões se sem papéis). */
export async function revokeRoleByPerson(
  deps: TeamDeps,
  input: { readonly tenantId: string; readonly personId: string; readonly role: TenantRole; readonly actorAccountId?: string | undefined; readonly audit?: IdentityAudit | undefined },
): Promise<{ revoked: boolean }> {
  const now = deps.now?.() ?? new Date();
  const tenant = uuidToBin(input.tenantId);
  const person = uuidToBin(input.personId);
  const out = await deps.db.transaction().execute(async (trx) => {
    const m = await trx
      .selectFrom('identity_tenant_membership')
      .selectAll()
      .where('tenant_id', '=', tenant)
      .where('person_id', '=', person)
      .where('role', '=', input.role)
      .where('state', '=', 'active')
      .forUpdate()
      .executeTakeFirst();
    if (!m) return { found: false as const, revoked: [] as Buffer[] };
    const membershipId = binToUuid(m.membership_id);
    await recordIdentityAudit(trx, input.audit, {
      action: 'team.remove',
      tenantId: input.tenantId,
      target: { type: 'membership', id: membershipId },
      details: { role: input.role },
    });
    await trx
      .updateTable('identity_tenant_membership')
      .set({ state: 'removed', version: Number(m.version) + 1, updated_at: now })
      .where('membership_id', '=', m.membership_id)
      .execute();
    await publish(
      trx,
      'identity.staff.removed.v1',
      { membership_id: membershipId, person_id: input.personId, role: input.role },
      {
        correlationId: input.audit?.correlationId ?? newId(),
        tenantId: input.tenantId,
        ...(input.actorAccountId ? { actor: { type: 'user' as const, id: input.actorAccountId } } : {}),
      },
    );
    const other = await trx
      .selectFrom('identity_tenant_membership')
      .select('membership_id')
      .where('tenant_id', '=', tenant)
      .where('person_id', '=', person)
      .where('state', '=', 'active')
      .executeTakeFirst();
    const revoked = other ? [] : await revokeSessionsIn(trx, await sessionsInTenant(trx, person, tenant), 'role_removed', { correlationId: newId(), tenantId: input.tenantId, now });
    return { found: true as const, revoked };
  });
  if (!out.found) return { revoked: false };
  await markRevoked(deps.revoked, out.revoked);
  await dropAuthzCache(deps, person, input.tenantId);
  return { revoked: true };
}

