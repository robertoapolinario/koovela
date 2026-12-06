import { newId } from '@koovela/platform-outbox';
import { binToUuid } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import type { SchedulingTenantDb } from '../db.ts';
import { enqueueSchedulingEvent } from '../events.ts';
import { doubleBookingDetectedTotal } from '../metrics.ts';

export interface DoubleBookingViolation {
  readonly target_kind: 'professional' | 'resource';
  readonly target_id: string;
  readonly occupancy_ids: readonly [string, string];
  readonly overlap_start: string;
  readonly overlap_end: string;
}

/**
 * Verificador periódico de invariante I / T058:
 * detecta eventuais ocupações ativas sobrepostas para o mesmo profissional ou recurso no banco
 * e publica `scheduling.double_booking.detected.v1` (apenas IDs e horários, sem PII) + métrica crítica.
 */
export async function checkDoubleBookingInvariants(
  tenantDb: Kysely<SchedulingTenantDb>,
  tenantId: string,
): Promise<DoubleBookingViolation[]> {
  const active = await tenantDb
    .selectFrom('scheduling_occupancy')
    .select(['occupancy_id', 'parent_occupancy_id', 'professional_id', 'resource_id', 'protected_start', 'protected_end'])
    .where('released_at', 'is', null)
    .orderBy('protected_start')
    .execute();

  const violations: DoubleBookingViolation[] = [];

  for (let i = 0; i < active.length; i += 1) {
    const a = active[i]!;
    const rootA = binToUuid(a.parent_occupancy_id ?? a.occupancy_id);
    const aStart = new Date(a.protected_start).getTime();
    const aEnd = new Date(a.protected_end).getTime();
    const aPro = binToUuid(a.professional_id);
    const aRes = a.resource_id ? binToUuid(a.resource_id) : null;

    for (let j = i + 1; j < active.length; j += 1) {
      const b = active[j]!;
      const bStart = new Date(b.protected_start).getTime();
      if (bStart >= aEnd) break;
      const bEnd = new Date(b.protected_end).getTime();
      if (bEnd <= aStart) continue;

      const rootB = binToUuid(b.parent_occupancy_id ?? b.occupancy_id);
      if (rootA === rootB) continue;

      const ovStart = new Date(Math.max(aStart, bStart)).toISOString();
      const ovEnd = new Date(Math.min(aEnd, bEnd)).toISOString();
      const bPro = binToUuid(b.professional_id);
      const bRes = b.resource_id ? binToUuid(b.resource_id) : null;

      if (aPro === bPro) {
        violations.push({
          target_kind: 'professional',
          target_id: aPro,
          occupancy_ids: [binToUuid(a.occupancy_id), binToUuid(b.occupancy_id)],
          overlap_start: ovStart,
          overlap_end: ovEnd,
        });
      }
      if (aRes && bRes && aRes === bRes) {
        violations.push({
          target_kind: 'resource',
          target_id: aRes,
          occupancy_ids: [binToUuid(a.occupancy_id), binToUuid(b.occupancy_id)],
          overlap_start: ovStart,
          overlap_end: ovEnd,
        });
      }
    }
  }

  const corr = newId();
  for (const v of violations) {
    doubleBookingDetectedTotal.add(1, { tenant_id: tenantId, target_kind: v.target_kind });
    await enqueueSchedulingEvent(
      tenantDb,
      'scheduling.double_booking.detected.v1',
      {
        target_kind: v.target_kind,
        target_id: v.target_id,
        occupancy_ids: [...v.occupancy_ids],
        overlap_start: v.overlap_start,
        overlap_end: v.overlap_end,
      },
      { tenantId, actorType: 'system', actorId: 'invariant-checker', correlationId: corr },
    );
  }

  return violations;
}
