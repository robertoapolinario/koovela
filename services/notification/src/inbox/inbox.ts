import type { Kysely } from 'kysely';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { NotificationGlobalDb } from '../db.ts';

export interface NewInboxItem {
  /** Id do aviso de origem: gravar de novo com o mesmo id não duplica. */
  readonly id?: string | undefined;
  readonly consumerId: string;
  readonly tenantId: string | null;
  readonly typeCode: string;
  readonly title: string;
  readonly body: string;
  readonly manageUrl?: string | undefined;
}

export interface InboxItemView {
  readonly inbox_item_id: string;
  readonly tenant_id: string | null;
  readonly type_code: string;
  readonly title: string;
  readonly body: string;
  readonly manage_url: string | null;
  readonly created_at: string;
  readonly read_at: string | null;
}

export const INBOX_PAGE = 30;

/** Central de avisos do consumidor (`notification_inbox_item`): global, com o tenant como campo (REQ-NOT-070). */
export class InboxStore {
  private readonly db: Kysely<NotificationGlobalDb>;

  constructor(db: Kysely<NotificationGlobalDb>) {
    this.db = db;
  }

  async add(item: NewInboxItem): Promise<string> {
    const id = item.id ?? newId();
    await this.db
      .insertInto('notification_inbox_item')
      .ignore()
      .values({
        id: uuidToBin(id),
        consumer_id: uuidToBin(item.consumerId),
        tenant_id: item.tenantId ? uuidToBin(item.tenantId) : null,
        type_code: item.typeCode,
        title: item.title.slice(0, 255),
        body: item.body,
        manage_url: item.manageUrl ?? null,
        read_at: null,
      })
      .execute();
    return id;
  }

  /** Mais novos primeiro. O id é UUIDv7: a ordem dele é a de criação e serve de cursor. */
  async list(consumerId: string, opts: { readonly cursor?: string | undefined; readonly limit?: number | undefined } = {}): Promise<{ items: InboxItemView[]; next_cursor: string | null }> {
    const limit = opts.limit ?? INBOX_PAGE;
    let q = this.db.selectFrom('notification_inbox_item').selectAll().where('consumer_id', '=', uuidToBin(consumerId));
    if (opts.cursor) q = q.where('id', '<', uuidToBin(opts.cursor));
    const rows = await q
      .orderBy('id', 'desc')
      .limit(limit + 1)
      .execute();
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((r) => ({
        inbox_item_id: binToUuid(r.id),
        tenant_id: r.tenant_id ? binToUuid(r.tenant_id) : null,
        type_code: r.type_code,
        title: r.title,
        body: r.body,
        manage_url: r.manage_url,
        created_at: r.created_at.toISOString(),
        read_at: r.read_at?.toISOString() ?? null,
      })),
      next_cursor: rows.length > limit && last ? binToUuid(last.id) : null,
    };
  }
}
