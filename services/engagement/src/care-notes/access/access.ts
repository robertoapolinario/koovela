import type { Kysely, Transaction } from 'kysely';
import { record, type AuditProfile } from '@koovela/platform-audit';
import { matrix } from '@koovela/platform-authz';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { EngagementTenantDb } from '../../db.ts';
import { DOMAIN } from '../../domain.ts';

/** Cache de 5 minutos para "atende o cliente" (spec 020, T008). */
export const ATTENDANCE_CACHE_TTL_MS = 5 * 60_000;
/** Permissão que o Proprietário concede ao Gerente na matriz da 003 (REQ-ANO-031). */
export const MANAGER_CARE_NOTE_GRANT = 'manager.care_note.read';
const TWELVE_MONTHS_MS = 365 * 24 * 60 * 60_000;

export type CareAccessRole = 'consumer' | 'professional' | 'receptionist' | 'manager' | 'owner' | 'support' | 'sre';

export interface CareAccessCaller {
  readonly kind: 'consumer' | 'staff' | 'support' | 'platform_admin';
  readonly accountId: string;
  readonly tenantId: string;
  readonly roles: readonly string[];
  readonly grants?: readonly string[] | undefined;
  /** Id na equipe (007). `null`: a conta não atende neste negócio. */
  readonly professionalId?: string | null | undefined;
  /** Filiais do Gerente; `null`/ausente: a rede. */
  readonly branchScope?: readonly string[] | null | undefined;
}

export interface CareNoteAccessTarget {
  readonly noteId: string;
  readonly businessId: string;
  readonly branchId?: string | undefined;
  readonly holderConsumerId: string;
  readonly authorAccountId: string;
  readonly authorProfessionalId: string;
}

export interface CareAccessAuditMeta {
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
}

interface CacheEntry {
  readonly allowed: boolean;
  readonly expiresAt: number;
}

const attendanceCache = new Map<string, CacheEntry>();

export function clearAttendanceCache(): void {
  attendanceCache.clear();
}

export interface CareAccessCheckDeps {
  readonly hasActiveAttendance: (input: {
    readonly tenantId: string;
    readonly businessId: string;
    readonly consumerId: string;
    readonly professionalId: string;
    readonly now: Date;
  }) => Promise<boolean>;
  readonly isFormerProfessional: (input: {
    readonly tenantId: string;
    readonly professionalId: string;
  }) => Promise<boolean>;
  readonly now?: (() => Date) | undefined;
}

function cacheKey(tenantId: string, businessId: string, consumerId: string, professionalId: string): string {
  return `${tenantId}:${businessId}:${consumerId}:${professionalId}`;
}

/**
 * Política central de leitura de anotação de atendimento (spec 020, T008; REQ-ANO-031..034).
 * - Suporte (inclusive em sessão aberta) e SRE: sempre negados.
 * - Recepção: sempre negada.
 * - Consumidor: lê apenas as próprias anotações (`holder_consumer_id`).
 * - Proprietário: lê todas do próprio tenant.
 * - Gerente: lê as da própria filial, e só com a liberação `manager.care_note.read` da matriz (003).
 * - Profissional: vínculo encerrado (`engagement_former_professional`) nunca lê; senão, lê
 *   se for o autor ou se atender o cliente (agendamento futuro confirmado ou concluído em 12 meses).
 */
export async function canReadCareNote(
  caller: CareAccessCaller,
  note: CareNoteAccessTarget,
  deps: CareAccessCheckDeps,
): Promise<boolean> {
  if (caller.kind === 'support' || caller.kind === 'platform_admin') return false;
  if (caller.roles.includes('support') || caller.roles.includes('sre')) return false;

  if (caller.kind === 'consumer') {
    return caller.accountId === note.holderConsumerId;
  }

  if (caller.roles.includes('owner')) return true;

  // Papéis se somam (REQ-IDN-052): sem a liberação, o Gerente que também atende segue pela regra do Colaborador.
  if (caller.roles.includes('manager') && caller.grants?.includes(MANAGER_CARE_NOTE_GRANT)) {
    if (!caller.branchScope || !note.branchId || caller.branchScope.includes(note.branchId)) return true;
  }

  if (caller.roles.includes('professional') && caller.professionalId !== null) {
    const proId = caller.professionalId ?? caller.accountId;
    const ended = await deps.isFormerProfessional({ tenantId: caller.tenantId, professionalId: proId });
    if (ended) return false;
    if (caller.accountId === note.authorAccountId || proId === note.authorProfessionalId) {
      return true;
    }
    const now = deps.now?.() ?? new Date();
    const key = cacheKey(caller.tenantId, note.businessId, note.holderConsumerId, proId);
    const cached = attendanceCache.get(key);
    if (cached && cached.expiresAt > now.getTime()) {
      return cached.allowed;
    }
    const allowed = await deps.hasActiveAttendance({
      tenantId: caller.tenantId,
      businessId: note.businessId,
      consumerId: note.holderConsumerId,
      professionalId: proId,
      now,
    });
    attendanceCache.set(key, { allowed, expiresAt: now.getTime() + ATTENDANCE_CACHE_TTL_MS });
    return allowed;
  }

  return false;
}

/** Implementação real sobre `engagement_appointment_ref` e `engagement_former_professional` no schema do tenant. */
export function tenantDbAccessDeps(tdb: Kysely<EngagementTenantDb>, now?: () => Date): CareAccessCheckDeps {
  return {
    now,
    async isFormerProfessional(input) {
      const row = await tdb
        .selectFrom('engagement_former_professional')
        .select('professional_id')
        .where('professional_id', '=', uuidToBin(input.professionalId))
        .executeTakeFirst();
      return Boolean(row);
    },
    async hasActiveAttendance(input) {
      const cutoff = new Date(input.now.getTime() - TWELVE_MONTHS_MS);
      const futureConfirmed = await tdb
        .selectFrom('engagement_appointment_ref')
        .select('appointment_id')
        .where('business_id', '=', uuidToBin(input.businessId))
        .where('consumer_id', '=', uuidToBin(input.consumerId))
        .where('professional_id', '=', uuidToBin(input.professionalId))
        .where('state', '=', 'CONFIRMADO')
        .where('start_at', '>=', input.now)
        .limit(1)
        .executeTakeFirst();
      if (futureConfirmed) return true;

      const inService = await tdb
        .selectFrom('engagement_appointment_ref')
        .select('appointment_id')
        .where('business_id', '=', uuidToBin(input.businessId))
        .where('consumer_id', '=', uuidToBin(input.consumerId))
        .where('professional_id', '=', uuidToBin(input.professionalId))
        .where('state', '=', 'EM_ATENDIMENTO')
        .limit(1)
        .executeTakeFirst();
      if (inService) return true;

      const recentCompleted = await tdb
        .selectFrom('engagement_appointment_ref')
        .select('appointment_id')
        .where('business_id', '=', uuidToBin(input.businessId))
        .where('consumer_id', '=', uuidToBin(input.consumerId))
        .where('professional_id', '=', uuidToBin(input.professionalId))
        .where('state', '=', 'CONCLUIDO')
        .where('completed_at', '>=', cutoff)
        .limit(1)
        .executeTakeFirst();
      return Boolean(recentCompleted);
    },
  };
}

/** Grava cada leitura/escrita de anotação na trilha sem nenhum conteúdo sensível (REQ-ANO-032). */
export async function auditCareNoteAccess(
  db: Kysely<EngagementTenantDb> | Transaction<EngagementTenantDb>,
  input: {
    readonly action: 'care_note.read' | 'consumer.care_note.read' | 'care_note.write';
    readonly result: 'allowed' | 'denied';
    readonly actorId: string;
    readonly actorProfile: string;
    readonly tenantId: string;
    readonly targetId: string;
    readonly meta: CareAccessAuditMeta;
    readonly operation: string;
  },
): Promise<void> {
  const category = matrix.actions[input.action]?.audit_category ?? 'tenant_admin';
  await record(db, DOMAIN, {
    category,
    action: input.action,
    result: input.result,
    actor: { id: input.actorId, profile: input.actorProfile as AuditProfile },
    tenantId: input.tenantId,
    target: { type: 'care_note', id: input.targetId },
    ip: input.meta.ip,
    requestId: input.meta.requestId,
    correlationId: input.meta.correlationId,
    details: { operation: input.operation },
  });
}
