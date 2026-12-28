import type { Envelope } from '@koovela/platform-outbox';
import { applyEngagementEnded } from '../../events/workforce.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { clearAttendanceCache } from './access.ts';

/** Permissão concedível pelo Proprietário ao Gerente na matriz da 003 (REQ-ANO-031). */
export const MANAGER_CARE_NOTE_GRANT = 'manager.care_note.read';

export function hasManagerCareNoteGrant(grants: readonly string[] | undefined): boolean {
  return Boolean(grants?.includes(MANAGER_CARE_NOTE_GRANT));
}

/**
 * Revoga o acesso do profissional a anotações e alertas no fim do vínculo
 * (`workforce.engagement.ended.v1`), gravando em `engagement_former_professional` e limpando o cache.
 */
export async function revokeCareAccessOnEngagementEnded(spaces: EngagementSpaces, env: Envelope): Promise<boolean> {
  const applied = await applyEngagementEnded(spaces, env);
  if (applied) {
    clearAttendanceCache();
  }
  return applied;
}
