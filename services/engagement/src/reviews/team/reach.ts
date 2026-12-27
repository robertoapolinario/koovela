import type { ExpressionBuilder } from 'kysely';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { TeamCaller } from '../../http/caller.ts';
import type { EngagementTenantDb, ReplyRole } from '../../db.ts';

/** Até onde a pessoa vê e responde (spec 016, Permissões): a rede, as filiais dela ou os próprios atendimentos. */
export interface Reach {
  /** `null`: todas as filiais. */
  readonly branchIds: readonly string[] | null;
  readonly professionalId: string | null;
  readonly roles: readonly string[];
}

const WHOLE_NETWORK = ['owner', 'support', 'sre'];
const BRANCH_ROLES = ['manager', 'receptionist'];
const has = (roles: readonly string[], some: readonly string[]): boolean => some.some((r) => roles.includes(r));

export async function reachOf(caller: TeamCaller, ownProfessionalId: () => Promise<string | null>): Promise<Reach> {
  const { roles } = caller;
  if (has(roles, WHOLE_NETWORK)) return { branchIds: null, professionalId: null, roles };
  return {
    branchIds: has(roles, BRANCH_ROLES) ? caller.branchScope : [],
    professionalId: roles.includes('professional') ? await ownProfessionalId() : null,
    roles,
  };
}

interface Attended {
  readonly branch_id: Buffer;
  readonly professional_id: Buffer | null;
}

const inBranches = (reach: Reach, r: Attended): boolean => reach.branchIds === null || reach.branchIds.includes(binToUuid(r.branch_id));
const isOwn = (reach: Reach, r: Attended): boolean => reach.professionalId !== null && r.professional_id !== null && binToUuid(r.professional_id) === reach.professionalId;

export const reaches = (reach: Reach, r: Attended): boolean => inBranches(reach, r) || isOwn(reach, r);

/** Em que papel a pessoa responde esta avaliação; `null` se não pode (a Recepção e o suporte só veem). */
export function replyRole(reach: Reach, r: Attended): ReplyRole | null {
  if (reach.roles.includes('owner')) return 'owner';
  if (reach.roles.includes('manager') && inBranches(reach, r)) return 'branch_manager';
  return isOwn(reach, r) ? 'professional' : null;
}

/** O mesmo alcance de `reaches`, como condição da consulta. */
export const withinReach = (reach: Reach) => (eb: ExpressionBuilder<{ r: EngagementTenantDb['engagement_review'] }, 'r'>) => {
  if (reach.branchIds === null) return eb.lit(true);
  return eb.or([
    ...(reach.branchIds.length > 0 ? [eb('r.branch_id', 'in', reach.branchIds.map(uuidToBin))] : []),
    ...(reach.professionalId ? [eb('r.professional_id', '=', uuidToBin(reach.professionalId))] : []),
  ]);
};
