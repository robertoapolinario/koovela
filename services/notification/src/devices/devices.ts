import type { Kysely } from 'kysely';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { fromJson, type NotificationGlobalDb } from '../db.ts';

export type DeviceChannel = 'push' | 'browser';

export interface DeviceRegistration {
  readonly channel: DeviceChannel;
  /** Token do Expo ou endpoint do Web Push. */
  readonly address: string;
  /** Chaves públicas da inscrição do navegador; vazio no push do app. */
  readonly keys?: Record<string, string> | undefined;
}

export interface Device extends DeviceRegistration {
  readonly keys: Record<string, string>;
}

/** Aparelhos do consumidor (`notification_destination`), usados pelo push do app e pelo Web Push (REQ-NOT-001). */
export class DeviceStore {
  private readonly db: Kysely<NotificationGlobalDb>;

  constructor(db: Kysely<NotificationGlobalDb>) {
    this.db = db;
  }

  /**
   * Registra o aparelho e o reativa se estava suspenso. O mesmo token é do último consumidor que entrou
   * no aparelho: o registro anterior sai, para um não receber os avisos do outro.
   */
  async register(consumerId: string, device: DeviceRegistration): Promise<void> {
    const consumer = uuidToBin(consumerId);
    const metadata = JSON.stringify(device.keys ?? {});
    await this.db.transaction().execute(async (trx) => {
      const others = await trx
        .selectFrom('notification_destination')
        .select('id')
        .where('channel', '=', device.channel)
        .where('token_or_endpoint', '=', device.address)
        .where('consumer_id', '!=', consumer)
        .execute();
      if (others.length > 0) {
        await trx.deleteFrom('notification_destination').where('id', 'in', others.map((o) => o.id)).execute();
      }
      await trx
        .insertInto('notification_destination')
        .values({
          id: uuidToBin(newId()),
          consumer_id: consumer,
          channel: device.channel,
          token_or_endpoint: device.address,
          metadata,
          suspend_reason: null,
        })
        .onDuplicateKeyUpdate({ metadata, state: 'active', suspend_reason: null, updated_at: new Date() })
        .execute();
    });
  }

  async listActive(consumerId: string): Promise<Device[]> {
    const rows = await this.db
      .selectFrom('notification_destination')
      .select(['channel', 'token_or_endpoint', 'metadata'])
      .where('consumer_id', '=', uuidToBin(consumerId))
      .where('state', '=', 'active')
      .execute();
    return rows.map((r) => ({
      channel: r.channel as DeviceChannel,
      address: r.token_or_endpoint,
      keys: fromJson<Record<string, string>>(r.metadata),
    }));
  }

  /** Situação dos destinos para o perfil, sem o token (REQ-NOT-065). */
  async summary(consumerId: string): Promise<{ channel: string; state: string; suspend_reason: string | null }[]> {
    return this.db
      .selectFrom('notification_destination')
      .select(['channel', 'state', 'suspend_reason'])
      .where('consumer_id', '=', uuidToBin(consumerId))
      .orderBy('created_at')
      .execute();
  }

  /** Token recusado pelo provedor: não volta a ser usado até o aparelho se registrar de novo. */
  async suspend(channel: DeviceChannel, address: string, reason: 'invalid_token'): Promise<void> {
    await this.db
      .updateTable('notification_destination')
      .set({ state: 'suspended', suspend_reason: reason, updated_at: new Date() })
      .where('channel', '=', channel)
      .where('token_or_endpoint', '=', address)
      .execute();
  }
}
