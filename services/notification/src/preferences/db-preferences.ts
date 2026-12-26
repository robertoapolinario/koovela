import type { Kysely } from 'kysely';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { NotificationGroup } from '../../seeds/catalog.ts';
import { fromJson, type NotificationGlobalDb } from '../db.ts';
import { defaultChannels, withInbox, type PreferenceChannel } from './preferences.ts';
import type { UnsubscribeChannel } from './unsubscribe.ts';

/** Preferências do consumidor em `notification_preference`, globais por consumidor (REQ-NOT-040/070). */
export class DbPreferencesStore {
  private readonly db: Kysely<NotificationGlobalDb>;

  constructor(db: Kysely<NotificationGlobalDb>) {
    this.db = db;
  }

  async get(consumerId: string, group: NotificationGroup): Promise<PreferenceChannel[]> {
    return (await this.list(consumerId, [group]))[group] ?? defaultChannels(group);
  }

  /** Canais de cada grupo pedido, com o padrão onde o consumidor ainda não escolheu. */
  async list(consumerId: string, groups: readonly NotificationGroup[]): Promise<Partial<Record<NotificationGroup, PreferenceChannel[]>>> {
    if (groups.length === 0) return {};
    const rows = await this.db
      .selectFrom('notification_preference')
      .select(['group', 'channels'])
      .where('consumer_id', '=', uuidToBin(consumerId))
      .where('group', 'in', [...groups])
      .execute();
    const saved = new Map(rows.map((r) => [r.group, fromJson<PreferenceChannel[]>(r.channels)]));
    return Object.fromEntries(groups.map((g) => [g, saved.get(g) ?? defaultChannels(g)]));
  }

  /** Grava todos os grupos de uma vez: ou valem todos, ou nenhum. */
  async setMany(consumerId: string, groups: Partial<Record<NotificationGroup, readonly PreferenceChannel[]>>): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      for (const [group, channels] of Object.entries(groups)) await this.save(trx, consumerId, group, channels ?? []);
    });
  }

  /**
   * Descadastro em um clique (REQ-NOT-041): tira o canal do grupo e guarda o registro do pedido.
   * Repetir o clique não duplica nada.
   */
  async unsubscribe(consumerId: string, group: NotificationGroup, channel: UnsubscribeChannel): Promise<void> {
    const consumer = uuidToBin(consumerId);
    await this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('notification_preference')
        .select('channels')
        .where('consumer_id', '=', consumer)
        .where('group', '=', group)
        .forUpdate()
        .executeTakeFirst();
      const current = row ? fromJson<PreferenceChannel[]>(row.channels) : defaultChannels(group);
      if (row && !current.includes(channel)) return;
      await this.save(trx, consumerId, group, current.filter((c) => c !== channel));
      await trx
        .insertInto('notification_unsubscribe')
        .values({ id: uuidToBin(newId()), consumer_id: consumer, tenant_id: null, group, channel })
        .execute();
    });
  }

  private async save(db: Kysely<NotificationGlobalDb>, consumerId: string, group: string, channels: readonly PreferenceChannel[]): Promise<void> {
    const value = JSON.stringify(withInbox(channels));
    await db
      .insertInto('notification_preference')
      .values({ id: uuidToBin(newId()), consumer_id: uuidToBin(consumerId), group, channels: value })
      .onDuplicateKeyUpdate({ channels: value, updated_at: new Date() })
      .execute();
  }
}
