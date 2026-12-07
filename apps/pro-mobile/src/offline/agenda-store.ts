import {
  checkInAppointment,
  checkOutAppointment,
  markAppointmentNoShow,
  type StaffAppointmentDetail,
} from '@koovela/sdk/appointments';

export interface OfflineAttendanceCommand {
  readonly idempotency_key: string;
  readonly appointment_id: string;
  readonly action: 'check_in' | 'check_out' | 'no_show';
  readonly recorded_at: string;
  readonly created_at: string;
}

export interface OfflineAgendaStorage {
  saveCachedAgenda(professionalId: string, syncedAt: string, items: readonly StaffAppointmentDetail[]): Promise<void>;
  loadCachedAgenda(professionalId: string): Promise<{ synced_at: string; items: StaffAppointmentDetail[] } | null>;
  enqueueCommand(cmd: OfflineAttendanceCommand): Promise<void>;
  listQueuedCommands(): Promise<OfflineAttendanceCommand[]>;
  removeCommand(idempotencyKey: string): Promise<void>;
}

/** Armazenamento SQLite local para janela de 7 dias e fila idempotente offline do app profissional (T051; REQ-AGE-052/053). */
export function createMemoryAgendaStorage(): OfflineAgendaStorage {
  const agendaByPro = new Map<string, { synced_at: string; items: StaffAppointmentDetail[] }>();
  const queue: OfflineAttendanceCommand[] = [];

  return {
    async saveCachedAgenda(professionalId, syncedAt, items) {
      agendaByPro.set(professionalId, { synced_at: syncedAt, items: [...items] });
    },
    async loadCachedAgenda(professionalId) {
      return agendaByPro.get(professionalId) ?? null;
    },
    async enqueueCommand(cmd) {
      if (!queue.some((q) => q.idempotency_key === cmd.idempotency_key)) {
        queue.push(cmd);
      }
    },
    async listQueuedCommands() {
      return [...queue];
    },
    async removeCommand(idempotencyKey) {
      const idx = queue.findIndex((q) => q.idempotency_key === idempotencyKey);
      if (idx >= 0) queue.splice(idx, 1);
    },
  };
}

let sqliteStorage: OfflineAgendaStorage | undefined;

export async function getOfflineAgendaStorage(): Promise<OfflineAgendaStorage> {
  if (sqliteStorage) return sqliteStorage;
  try {
    const sqlite = await import('expo-sqlite');
    const db = await sqlite.openDatabaseAsync('koovela_pro_agenda.db');
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS cached_agenda (
        professional_id TEXT PRIMARY KEY,
        synced_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS offline_queue (
        idempotency_key TEXT PRIMARY KEY,
        appointment_id TEXT NOT NULL,
        action TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);

    sqliteStorage = {
      async saveCachedAgenda(professionalId, syncedAt, items) {
        await db.runAsync(
          `INSERT INTO cached_agenda (professional_id, synced_at, payload_json)
           VALUES (?, ?, ?)
           ON CONFLICT(professional_id) DO UPDATE SET synced_at=excluded.synced_at, payload_json=excluded.payload_json`,
          [professionalId, syncedAt, JSON.stringify(items)],
        );
      },
      async loadCachedAgenda(professionalId) {
        const row = await db.getFirstAsync<{ synced_at: string; payload_json: string }>(
          `SELECT synced_at, payload_json FROM cached_agenda WHERE professional_id = ?`,
          [professionalId],
        );
        if (!row) return null;
        return { synced_at: row.synced_at, items: JSON.parse(row.payload_json) as StaffAppointmentDetail[] };
      },
      async enqueueCommand(cmd) {
        await db.runAsync(
          `INSERT OR IGNORE INTO offline_queue (idempotency_key, appointment_id, action, recorded_at, created_at)
           VALUES (?, ?, ?, ?, ?)`,
          [cmd.idempotency_key, cmd.appointment_id, cmd.action, cmd.recorded_at, cmd.created_at],
        );
      },
      async listQueuedCommands() {
        return await db.getAllAsync<OfflineAttendanceCommand>(
          `SELECT idempotency_key, appointment_id, action, recorded_at, created_at FROM offline_queue ORDER BY created_at ASC`,
        );
      },
      async removeCommand(idempotencyKey) {
        await db.runAsync(`DELETE FROM offline_queue WHERE idempotency_key = ?`, [idempotencyKey]);
      },
    };
    return sqliteStorage;
  } catch {
    sqliteStorage = createMemoryAgendaStorage();
    return sqliteStorage;
  }
}

export async function flushOfflineQueue(
  storage: OfflineAgendaStorage,
): Promise<{ readonly synced: number; readonly conflicts: number }> {
  const pending = await storage.listQueuedCommands();
  let synced = 0;
  let conflicts = 0;

  for (const cmd of pending) {
    const headers = { 'Idempotency-Key': cmd.idempotency_key };
    try {
      const res =
        cmd.action === 'check_in'
          ? await checkInAppointment(cmd.appointment_id, { recorded_offline: true, recorded_at: cmd.recorded_at }, { headers })
          : cmd.action === 'check_out'
            ? await checkOutAppointment(cmd.appointment_id, { recorded_offline: true, recorded_at: cmd.recorded_at }, { headers })
            : await markAppointmentNoShow(cmd.appointment_id, { reason: 'Registrado offline' }, { headers });

      const status = (res as { status: number }).status;
      if (status === 200) {
        synced += 1;
        await storage.removeCommand(cmd.idempotency_key);
      } else if (status === 409 || status === 404 || status === 422) {
        conflicts += 1;
        await storage.removeCommand(cmd.idempotency_key);
      }
    } catch {
      // Continua tentando os próximos itens; mantém comando se ainda estiver sem rede.
    }
  }

  return { synced, conflicts };
}
