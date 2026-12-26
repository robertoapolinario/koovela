import { createHash, randomBytes } from 'node:crypto';

export interface ManageLinkRecord {
  id: string;
  appointmentId: string;
  consumerId: string;
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  uses: number;
}

export function hashManageToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** O link vale até 24 h depois do horário do agendamento (REQ-NOT-020). */
export const linkExpiry = (appointmentAt: Date): Date => new Date(appointmentAt.getTime() + 24 * 60 * 60 * 1000);

/** Links em memória: só para teste de unidade. O domínio usa `DbManageLinkStore`. */
export class ManageLinkStore {
  private readonly links = new Map<string, ManageLinkRecord>();

  issue(appointmentId: string, consumerId: string, appointmentAt: Date): { token: string; record: ManageLinkRecord } {
    const token = randomBytes(16).toString('hex'); // 128-bit token
    const tokenHash = hashManageToken(token);
    const expiresAt = linkExpiry(appointmentAt);
    const record: ManageLinkRecord = {
      id: `ml-${tokenHash.slice(0, 8)}`,
      appointmentId,
      consumerId,
      tokenHash,
      expiresAt,
      revokedAt: null,
      uses: 0,
    };
    this.links.set(tokenHash, record);
    return { token, record };
  }

  validate(token: string, now: Date = new Date()): ManageLinkRecord | null {
    const tokenHash = hashManageToken(token);
    const record = this.links.get(tokenHash);
    if (!record) return null;
    if (record.revokedAt !== null) return null;
    if (record.expiresAt.getTime() <= now.getTime()) return null;
    record.uses += 1;
    return record;
  }

  revoke(token: string, now: Date = new Date()): boolean {
    const tokenHash = hashManageToken(token);
    const record = this.links.get(tokenHash);
    if (!record) return false;
    record.revokedAt = now;
    return true;
  }
}
