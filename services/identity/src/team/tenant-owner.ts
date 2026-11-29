import type { Kysely } from 'kysely';
import { authzCacheParts } from '@koovela/platform-authz';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, globalKey, uuidToBin } from '@koovela/platform-tenancy';
import { recordIdentityAudit, type IdentityAudit } from '../audit.ts';
import type { IdentityDb } from '../db.ts';
import { publish } from '../events.ts';

/**
 * Vínculo de Proprietário criado pelo onboarding (spec 003, correção de 2026-11-29, T100;
 * REQ-IDN-084): o `tenancy` (credencial de serviço) pede, para a conta de equipe autenticada que
 * iniciou o onboarding, os papéis `owner` (e `professional`, no caminho solo) no tenant que acabou de
 * criar. Idempotente: repetir devolve os mesmos vínculos. Tenant que já tem outro Proprietário → 409
 * (o caminho para ele é o convite). Conta inexistente, desativada ou da Gestão → 404.
 */
export interface TenantOwnerDeps {
  readonly db: Kysely<IdentityDb>;
  readonly dropCache?: ((keys: string[]) => Promise<unknown>) | undefined;
}

export async function grantTenantOwner(
  deps: TenantOwnerDeps,
  input: { readonly tenantId: string; readonly accountId: string; readonly roles: readonly ('owner' | 'professional')[] },
  audit?: IdentityAudit,
): Promise<{ person_id: string; roles: string[] }> {
  if (!input.roles.includes('owner')) throw new AppError('platform.validation', 400);
  const tenant = uuidToBin(input.tenantId);
  const out = await deps.db.transaction().execute(async (trx) => {
    const acc = await trx.selectFrom('identity_staff_account').select(['person_id', 'kind', 'state']).where('account_id', '=', uuidToBin(input.accountId)).executeTakeFirst();
    if (!acc || acc.kind !== 'tenant_staff' || acc.state !== 'active') throw new AppError('platform.not_found', 404);
    const owners = await trx.selectFrom('identity_tenant_membership').select(['person_id']).where('tenant_id', '=', tenant).where('role', '=', 'owner').where('state', '=', 'active').forUpdate().execute();
    if (owners.some((o) => !o.person_id.equals(acc.person_id))) throw new AppError('identity.tenant_has_owner', 409);
    const created: string[] = [];
    for (const role of [...new Set(input.roles)]) {
      const dup = await trx.selectFrom('identity_tenant_membership').select(['membership_id', 'state']).where('tenant_id', '=', tenant).where('person_id', '=', acc.person_id).where('role', '=', role).executeTakeFirst();
      if (dup?.state === 'active') continue;
      const membershipId = dup ? binToUuid(dup.membership_id) : newId();
      if (dup) await trx.updateTable('identity_tenant_membership').set({ state: 'active', updated_at: new Date() }).where('membership_id', '=', dup.membership_id).execute();
      else await trx.insertInto('identity_tenant_membership').values({ membership_id: uuidToBin(membershipId), tenant_id: tenant, person_id: acc.person_id, role, branch_scope: null, grants: null, state: 'active' }).execute();
      created.push(role);
      await publish(trx, 'identity.staff.joined.v1', { membership_id: membershipId, person_id: binToUuid(acc.person_id), role }, { correlationId: audit?.correlationId ?? newId(), tenantId: input.tenantId });
    }
    if (created.length) {
      await recordIdentityAudit(trx, audit, { action: 'internal.identity.tenant_owner_grant', tenantId: input.tenantId, target: { type: 'staff_account', id: input.accountId }, details: { roles: created } });
    }
    const roles = await trx.selectFrom('identity_tenant_membership').select('role').where('tenant_id', '=', tenant).where('person_id', '=', acc.person_id).where('state', '=', 'active').execute();
    return { person_id: binToUuid(acc.person_id), roles: roles.map((r) => r.role).sort() };
  });
  await deps.dropCache?.([globalKey(...authzCacheParts('staff', input.accountId, input.tenantId))]);
  return out;
}
