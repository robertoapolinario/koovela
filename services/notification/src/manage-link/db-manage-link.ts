import { randomBytes } from 'node:crypto';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { NotificationSpaces } from '../tenant-db.ts';
import type { AttendanceConfirmation } from './actions.ts';
import { hashManageToken, linkExpiry } from './manage-link.ts';

export interface ManageLinkView {
  readonly tenantId: string;
  readonly appointmentId: string;
  readonly consumerId: string;
  readonly expiresAt: Date;
}

const TENANT_BYTES = 16;
const SECRET_BYTES = 16;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** O token não é de um tenant provisionado: para quem chama, é um link que não existe. */
const isUnknownTenant = (e: unknown): boolean =>
  ['ER_BAD_DB_ERROR', 'ER_NO_SUCH_TABLE', 'ER_DBACCESS_DENIED_ERROR', 'ER_TABLEACCESS_DENIED_ERROR'].includes((e as { code?: string }).code ?? '');

/**
 * Link de gestão no schema do tenant (`notification_manage_link`; REQ-NOT-020/023). Quem abre o link não
 * tem login nem slug, então o token leva o id do tenant e mais 128 bits aleatórios. O id só diz em que
 * schema procurar: sem o segredo, o hash não confere. No banco fica só o hash.
 */
export class DbManageLinkStore {
  private readonly spaces: NotificationSpaces;

  constructor(spaces: NotificationSpaces) {
    this.spaces = spaces;
  }

  async issue(input: { readonly tenantId: string; readonly appointmentId: string; readonly consumerId: string; readonly appointmentAt: Date }): Promise<{ token: string; expiresAt: Date }> {
    const token = Buffer.concat([uuidToBin(input.tenantId), randomBytes(SECRET_BYTES)]).toString('base64url');
    const expiresAt = linkExpiry(input.appointmentAt);
    await this.spaces
      .tenant(input.tenantId)
      .insertInto('notification_manage_link')
      .values({
        id: uuidToBin(newId()),
        appointment_id: uuidToBin(input.appointmentId),
        consumer_id: uuidToBin(input.consumerId),
        token_hash: hashManageToken(token),
        expires_at: expiresAt,
        revoked_at: null,
      })
      .execute();
    return { token, expiresAt };
  }

  /** Abre o link e conta o uso. Desconhecido, vencido ou revogado: `null`, sem dizer qual dos três. */
  async open(token: string, now: Date = new Date()): Promise<ManageLinkView | null> {
    const tenantId = tenantOf(token);
    if (!tenantId) return null;
    const hash = hashManageToken(token);
    try {
      const db = this.spaces.tenant(tenantId);
      const used = await db
        .updateTable('notification_manage_link')
        .set((eb) => ({ uses: eb('uses', '+', 1) }))
        .where('token_hash', '=', hash)
        .where('revoked_at', 'is', null)
        .where('expires_at', '>', now)
        .executeTakeFirst();
      if (used.numUpdatedRows === 0n) return null;
      const row = await db
        .selectFrom('notification_manage_link')
        .select(['appointment_id', 'consumer_id', 'expires_at'])
        .where('token_hash', '=', hash)
        .executeTakeFirstOrThrow();
      return { tenantId, appointmentId: binToUuid(row.appointment_id), consumerId: binToUuid(row.consumer_id), expiresAt: row.expires_at };
    } catch (e) {
      if (isUnknownTenant(e)) return null;
      throw e;
    }
  }

  /** Confirma a presença sem OTP (REQ-NOT-021). Confirmar de novo mantém o primeiro horário. */
  async confirmAttendance(token: string, channel: string, now: Date = new Date()): Promise<AttendanceConfirmation | null> {
    const link = await this.open(token, now);
    if (!link) return null;
    const db = this.spaces.tenant(link.tenantId);
    const appointment = uuidToBin(link.appointmentId);
    await db
      .insertInto('notification_attendance_confirmation')
      .ignore()
      .values({ id: uuidToBin(newId()), appointment_id: appointment, consumer_id: uuidToBin(link.consumerId), channel, confirmed_at: now })
      .execute();
    const row = await db
      .selectFrom('notification_attendance_confirmation')
      .select(['channel', 'confirmed_at'])
      .where('appointment_id', '=', appointment)
      .executeTakeFirstOrThrow();
    return { appointmentId: link.appointmentId, consumerId: link.consumerId, channel: row.channel, confirmedAt: row.confirmed_at };
  }

  async isAttendanceConfirmed(link: ManageLinkView): Promise<boolean> {
    const row = await this.spaces
      .tenant(link.tenantId)
      .selectFrom('notification_attendance_confirmation')
      .select('id')
      .where('appointment_id', '=', uuidToBin(link.appointmentId))
      .executeTakeFirst();
    return row !== undefined;
  }

  /** Revoga os links ainda válidos do agendamento. */
  async revokeForAppointment(tenantId: string, appointmentId: string, now: Date = new Date()): Promise<number> {
    const r = await this.spaces
      .tenant(tenantId)
      .updateTable('notification_manage_link')
      .set({ revoked_at: now })
      .where('appointment_id', '=', uuidToBin(appointmentId))
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    return Number(r.numUpdatedRows);
  }
}

function tenantOf(token: string): string | null {
  if (!TOKEN.test(token)) return null;
  const raw = Buffer.from(token, 'base64url');
  return raw.length === TENANT_BYTES + SECRET_BYTES ? binToUuid(raw.subarray(0, TENANT_BYTES)) : null;
}
