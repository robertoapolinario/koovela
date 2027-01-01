import type { OfferChannel } from '@koovela/platform-crypto';
import { sql, type Kysely } from 'kysely';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { fromJson, type NotificationTenantDb } from '../db.ts';

type Db = Kysely<NotificationTenantDb>;

export interface OfferContext {
  readonly offer_id: string;
  readonly business_id: string;
  readonly branch_id: string;
  readonly item_kind: string;
  readonly item_id: string;
  readonly starts: readonly string[];
  readonly expires_at: string;
  /** Só na oferta de horário ocioso: o que a pessoa ganha e por onde ela aceitou receber. */
  readonly idle?:
    | {
        readonly professional_id: string;
        readonly discount_bps: number;
        /** Em texto, já com o desconto; nulo quando o negócio não publica preço. */
        readonly price_cents: string | null;
        readonly channels: readonly OfferChannel[];
      }
    | undefined;
}

/** Retenção pela triagem ou decisão da moderação sobre uma avaliação (spec 016). O motivo chega já conferido, sem dado pessoal. */
export type ReviewModeration = { readonly hold_reason: string } | { readonly decision: string; readonly reason: string };

/** Dados do evento para montar o texto na hora do envio. Só identificadores, datas e valores; nunca nome ou contato. */
export interface MessageContext {
  /** Estados do agendamento em que o aviso ainda faz sentido (REQ-NOT-031). */
  readonly valid_states?: readonly string[] | undefined;
  readonly at?: string | undefined;
  /** Aviso à equipe: a filial e o colaborador que definem quem recebe. */
  readonly branch_id?: string | undefined;
  readonly professional_id?: string | null | undefined;
  readonly moderation?: ReviewModeration | undefined;
  /** Centavos em texto: o contexto é gravado em JSON, que não tem inteiro grande. */
  readonly previous_price_cents?: string | undefined;
  readonly new_price_cents?: string | undefined;
  /** Vaga ofertada (spec 014): sem agendamento ainda, o lugar e o serviço vêm do próprio evento. */
  readonly offer?: OfferContext | undefined;
  /** Spec 020: pedido ou revogação de consentimento (sem token). */
  readonly request_id?: string | undefined;
  readonly business_id?: string | undefined;
  /** Sessões restantes de pacote a vencer (spec 011 T064). */
  readonly remaining?: number | undefined;
  /** Chargeback aberto (spec 011 / 012): somente identificadores, centavos em texto, prazo e motivo. */
  readonly chargeback_id?: string | undefined;
  readonly payment_id?: string | undefined;
  readonly amount_cents?: string | undefined;
  readonly due_at?: string | null | undefined;
  readonly reason_code?: string | null | undefined;
  /** Consumo de SMS no mês e a cota, no aviso de 80% (REQ-NOT-063). */
  readonly sms_sent?: number | undefined;
  readonly sms_quota?: number | undefined;
}

export interface NewMessage {
  readonly key: string;
  readonly typeCode: string;
  readonly consumerId: string;
  readonly appointmentId?: string | undefined;
  readonly context?: MessageContext | undefined;
}

export interface ClaimedMessage {
  readonly id: string;
  readonly typeCode: string;
  readonly consumerId: string;
  readonly appointmentId: string | null;
  readonly context: MessageContext;
  readonly attempts: number;
}

export const MAX_ATTEMPTS = 5;
/** Tempo em `preparing` ou `sending` a partir do qual o processo que pegou a mensagem é dado como morto. */
export const STUCK_AFTER_MS = 2 * 60_000;

/** Enfileira um aviso. A chave (evento + destinatário) é única: repetir não cria outro (REQ-NOT-031). */
export async function queueMessage(db: Db, m: NewMessage): Promise<string | null> {
  const id = newId();
  const r = await db
    .insertInto('notification_message')
    .ignore()
    .values({
      id: uuidToBin(id),
      idempotency_key: m.key,
      type_code: m.typeCode,
      recipient_id: uuidToBin(m.consumerId),
      appointment_id: m.appointmentId ? uuidToBin(m.appointmentId) : null,
      context: JSON.stringify(m.context ?? {}),
      next_attempt_at: null,
    })
    .executeTakeFirst();
  return Number(r.numInsertedOrUpdatedRows ?? 0n) > 0 ? id : null;
}

/** Pega a mensagem para este processo. `next_attempt_at` passa a marcar quando ela foi pega. */
export async function claimMessage(db: Db, id: string, now: Date): Promise<ClaimedMessage | null> {
  const r = await db
    .updateTable('notification_message')
    .set((eb) => ({ state: 'preparing', attempts: eb('attempts', '+', 1), next_attempt_at: now }))
    .where('id', '=', uuidToBin(id))
    .where('state', '=', 'queued')
    .where((eb) => eb.or([eb('next_attempt_at', 'is', null), eb('next_attempt_at', '<=', now)]))
    .executeTakeFirst();
  if (r.numUpdatedRows === 0n) return null;
  const row = await db.selectFrom('notification_message').selectAll().where('id', '=', uuidToBin(id)).executeTakeFirstOrThrow();
  return {
    id,
    typeCode: row.type_code,
    consumerId: binToUuid(row.recipient_id),
    appointmentId: row.appointment_id ? binToUuid(row.appointment_id) : null,
    context: fromJson<MessageContext | null>(row.context) ?? {},
    attempts: Number(row.attempts),
  };
}

/** Última barreira antes do provedor. Se outro processo já assumiu a mensagem, devolve `false` e nada sai. */
export async function markSending(db: Db, m: ClaimedMessage, now: Date): Promise<boolean> {
  const r = await db
    .updateTable('notification_message')
    .set({ state: 'sending', next_attempt_at: now })
    .where('id', '=', uuidToBin(m.id))
    .where('state', '=', 'preparing')
    .where('attempts', '=', m.attempts)
    .executeTakeFirst();
  return r.numUpdatedRows > 0n;
}

export async function finishMessage(db: Db, id: string, state: 'sent' | 'failed' | 'skipped'): Promise<void> {
  await db.updateTable('notification_message').set({ state, next_attempt_at: null }).where('id', '=', uuidToBin(id)).execute();
}

/** Volta para a fila com espera crescente; esgotadas as tentativas, falha de vez. */
export async function retryMessage(db: Db, m: ClaimedMessage, now: Date): Promise<'queued' | 'failed'> {
  if (m.attempts >= MAX_ATTEMPTS) {
    await finishMessage(db, m.id, 'failed');
    return 'failed';
  }
  await db
    .updateTable('notification_message')
    .set({ state: 'queued', next_attempt_at: new Date(now.getTime() + 30_000 * 2 ** (m.attempts - 1)) })
    .where('id', '=', uuidToBin(m.id))
    .execute();
  return 'queued';
}

/** Adia o aviso para `until` sem gastar tentativa: nada foi pedido ao provedor. */
export async function deferMessage(db: Db, m: ClaimedMessage, until: Date): Promise<void> {
  await db
    .updateTable('notification_message')
    .set({ state: 'queued', attempts: m.attempts - 1, next_attempt_at: until })
    .where('id', '=', uuidToBin(m.id))
    .execute();
}

/**
 * Mensagens de processo que caiu: a que estava sendo montada volta para a fila; a que já podia ter saído
 * pelo provedor fica como falha, para nunca chegar duas vezes (a central de avisos já tem o texto).
 */
export async function recoverStuck(db: Db, now: Date): Promise<number> {
  const limit = new Date(now.getTime() - STUCK_AFTER_MS);
  const requeued = await db.updateTable('notification_message').set({ state: 'queued', next_attempt_at: null }).where('state', '=', 'preparing').where('next_attempt_at', '<', limit).executeTakeFirst();
  const unknown = await db.updateTable('notification_message').set({ state: 'failed', next_attempt_at: null }).where('state', '=', 'sending').where('next_attempt_at', '<', limit).executeTakeFirst();
  return Number(requeued.numUpdatedRows + unknown.numUpdatedRows);
}

export async function dueMessageIds(db: Db, now: Date, limit = 100): Promise<string[]> {
  const rows = await db
    .selectFrom('notification_message')
    .select('id')
    .where('state', '=', 'queued')
    .where((eb) => eb.or([eb('next_attempt_at', 'is', null), eb('next_attempt_at', '<=', now)]))
    .orderBy('created_at')
    .limit(limit)
    .execute();
  return rows.map((r) => binToUuid(r.id));
}

export async function recordDelivery(
  db: Db,
  d: { readonly messageId: string; readonly channel: string; readonly provider: string; readonly providerRef?: string | undefined; readonly state: 'sent' | 'failed'; readonly failureReason?: string | undefined },
): Promise<void> {
  await db
    .insertInto('notification_delivery')
    .values({
      id: uuidToBin(newId()),
      message_id: uuidToBin(d.messageId),
      channel: d.channel,
      provider: d.provider,
      provider_ref: d.providerRef?.slice(0, 255) ?? null,
      state: d.state,
      failure_reason: d.failureReason ?? null,
    })
    .execute();
  if (d.state !== 'sent') return;
  await db
    .insertInto('notification_usage_daily')
    .values({ day: sql<string>`UTC_DATE()`, channel: d.channel, sent_count: 1 })
    .onDuplicateKeyUpdate({ sent_count: sql<number>`sent_count + 1` })
    .execute();
}
