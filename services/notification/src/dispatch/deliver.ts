import type { Kysely } from 'kysely';
import { signOfferUnsubscribe, type OfferChannel } from '@koovela/platform-crypto';
import { createLogger } from '@koovela/platform-logger';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { NOTIFICATION_CATALOG, type NotificationChannel } from '../../seeds/catalog.ts';
import { findAppointmentRef, visiblePlace, type PlaceRef } from '../appointment-view.ts';
import type { ConsumerContact } from '../clients/ports.ts';
import type { NotificationTenantDb } from '../db.ts';
import { DeviceStore, type Device } from '../devices/devices.ts';
import { InboxStore } from '../inbox/inbox.ts';
import { DbManageLinkStore } from '../manage-link/db-manage-link.ts';
import { claimMessage, deferMessage, finishMessage, markSending, recordDelivery, retryMessage, type ClaimedMessage, type OfferContext } from '../messages/messages.ts';
import { recordLimitReached } from '../metrics.ts';
import { selectChannels } from '../policy/select.ts';
import { DbPreferencesStore } from '../preferences/db-preferences.ts';
import { signUnsubscribeLink } from '../preferences/unsubscribe.ts';
import { inQuietHours } from '../reminders/schedule.ts';
import { loadSettings } from '../settings.ts';
import { applyChannelPolicy, applyTemplateOverride, loadActiveChannelPolicy, loadActiveTemplates } from '../templates/overrides.ts';
import { renderNotification } from '../templates/render.ts';
import { smsLimitReached, smsResumesAt, warnSmsQuota } from '../usage/sms-limit.ts';
import { moderationText } from '../templates/review-moderation.ts';
import { deliverToStaff, STAFF_TYPES } from './deliver-staff.ts';
import type { DeliverDeps, DeliverResult } from './deliver-types.ts';

export type { DeliverDeps, DeliverResult } from './deliver-types.ts';

const log = createLogger({ service: 'notification', level: 'info' });

type Channel = Exclude<NotificationChannel, 'inbox' | 'whatsapp'> | 'browser';

interface Prepared {
  readonly contact: ConsumerContact;
  readonly devices: readonly Device[];
  readonly channels: readonly Channel[];
  /** Sai mesmo com o limite diário de SMS atingido (REQ-NOT-062). */
  readonly urgent: boolean;
  /** Quando o SMS adiado pode sair, ou `null` se até lá o aviso já não serve. */
  deferUntil(now: Date): Date | null;
  compose(channel: Channel | 'inbox', manageUrl?: string): { subject: string; text: string; html: string };
  /** Emite um link novo para os canais que abrem sem login (REQ-NOT-020). */
  manageUrl(): Promise<string | undefined>;
}

const SMS_MAX = 160;
const SERIES = 'series_';
/** Avisos que levam à tela da própria avaliação (C16, W18). */
const REVIEW_TYPES: readonly string[] = ['review_request', 'review_request_reminder', 'review_reply', 'review_held', 'review_decision'];

/** Data e hora no fuso da filial (REQ-NOT-011), ex.: "15/12 às 14:00". */
export function localDateTime(at: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('pt-BR', { timeZone: timezone, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const p = (type: string) => parts.find((x) => x.type === type)?.value ?? '';
  return `${p('day')}/${p('month')} às ${p('hour')}:${p('minute')}`;
}

const brl = (cents: string): string => `R$ ${BigInt(cents) / 100n},${String(BigInt(cents) % 100n).padStart(2, '0')}`;

/** Envia uma mensagem da fila: confere o estado atual, monta o texto, grava na central e usa o primeiro canal que aceitar. */
export async function deliverMessage(deps: DeliverDeps, tenantId: string, messageId: string): Promise<DeliverResult> {
  const now = deps.now ?? (() => new Date());
  const db = deps.spaces.tenant(tenantId);
  const message = await claimMessage(db, messageId, now());
  if (!message) return 'not_claimed';

  if (STAFF_TYPES.includes(message.typeCode)) {
    return deliverToStaff(deps, db, tenantId, message, now(), (err) =>
      log.warn({ reason: (err as { code?: string }).code ?? (err as Error).name, tenant_id: tenantId, message_id: message.id, type_code: message.typeCode, attempt: message.attempts }, 'aviso à equipe não saiu'),
    );
  }

  let prepared: Prepared | null;
  let link: string | undefined;
  try {
    prepared = await prepare(deps, db, tenantId, message);
    if (!prepared) {
      await finishMessage(db, message.id, 'skipped');
      return 'skipped';
    }
    const { subject, text } = prepared.compose('inbox');
    await new InboxStore(deps.spaces.global).add({ id: message.id, consumerId: message.consumerId, tenantId, typeCode: message.typeCode, title: subject, body: text, manageUrl: signedInUrl(deps, message) });
    if (prepared.channels.some((c) => c === 'sms' || c === 'email')) link = await prepared.manageUrl();
  } catch (err) {
    log.warn({ err, tenant_id: tenantId, message_id: message.id, type_code: message.typeCode, attempt: message.attempts }, 'aviso não preparado');
    return (await retryMessage(db, message, now())) === 'queued' ? 'retry' : 'failed';
  }

  if (prepared.channels.length === 0) {
    await finishMessage(db, message.id, 'sent');
    return 'inbox_only';
  }
  if (!(await markSending(db, message, now()))) return 'not_claimed';
  let smsHeld = false;
  for (const channel of prepared.channels) {
    if (channel === 'sms' && (await smsLimitReached(deps.spaces, db, tenantId))) {
      recordLimitReached('sms');
      if (!prepared.urgent) {
        smsHeld = true;
        continue;
      }
    }
    if (await sendBy(deps, db, message, prepared, channel, link)) {
      await finishMessage(db, message.id, 'sent');
      if (channel === 'sms') await warnSmsQuota(deps, db, tenantId);
      return 'sent';
    }
  }
  if (smsHeld) {
    const until = prepared.deferUntil(now());
    if (until) {
      await deferMessage(db, message, until);
      return 'deferred';
    }
    // O aviso já está na central da pessoa; por SMS, chegaria depois da hora.
    await finishMessage(db, message.id, 'skipped');
    return 'skipped';
  }
  return (await retryMessage(db, message, now())) === 'queued' ? 'retry' : 'failed';
}

/** Link de tela que pede login (avaliação, vaga da fila): pode ficar guardado na central, ao contrário do link de gestão. */
function signedInUrl(deps: DeliverDeps, message: ClaimedMessage): string | undefined {
  const { offer } = message.context;
  if (offer) return deps.links.offer ? `${deps.links.offer}/${offer.offer_id}` : undefined;
  return REVIEW_TYPES.includes(message.typeCode) && deps.links.review && message.appointmentId ? `${deps.links.review}/${message.appointmentId}` : undefined;
}

async function prepare(deps: DeliverDeps, db: Kysely<NotificationTenantDb>, tenantId: string, message: ClaimedMessage): Promise<Prepared | null> {
  const { context, consumerId, appointmentId } = message;
  if (appointmentId && context.valid_states) {
    const state = await deps.ports.appointmentState(tenantId, appointmentId);
    if (state === null || !context.valid_states.includes(state)) return null;
  }
  // Vaga com o prazo vencido não serve mais: a pessoa continua na fila e recebe a próxima.
  const { offer } = context;
  if (offer && new Date(offer.expires_at) <= (deps.now?.() ?? new Date())) return null;
  const contact = await deps.ports.contact(consumerId);
  if (!contact) return null;

  const [settings, devices, ref] = await Promise.all([
    loadSettings(db),
    new DeviceStore(deps.spaces.global).listActive(consumerId),
    appointmentId ? findAppointmentRef(db, appointmentId) : undefined,
  ]);
  const { business, branch, timezone, health, discreet, itemName } = await visiblePlace(deps.ports, settings, tenantId, offer ? offerPlace(offer) : ref);
  const businesses = context.business_id ? await deps.ports.businesses(tenantId) : [];
  const careBusinessName = context.business_id ? businesses.find((b) => b.business_id === context.business_id)?.name : undefined;
  const businessName = careBusinessName ?? business?.name ?? 'seu estabelecimento';
  const idle = offer?.idle;
  // Oferta com desconto não existe em saúde nem sai no silêncio (REQ-FIL-031 e 035); o prazo dela venceria antes do fim dele.
  if (idle && (health || inQuietHours(deps.now?.() ?? new Date(), settings.reminders, timezone))) return null;
  const professionalName = idle
    ? await deps.ports.professionalName?.({ tenantId, branchId: offer.branch_id, itemKind: offer.item_kind, itemId: offer.item_id, professionalId: idle.professional_id }).catch(() => null)
    : null;
  const optOutUrl = (channel: Channel | 'inbox'): string | undefined =>
    offer && isOfferChannel(channel) && deps.links.offerUnsubscribe && deps.offerUnsubscribeSecret
      ? `${deps.links.offerUnsubscribe}${signOfferUnsubscribe({ tenantId, consumerId, businessId: offer.business_id, channel }, deps.offerUnsubscribeSecret)}`
      : undefined;

  const when = offer?.starts[0] ? new Date(offer.starts[0]) : ref && !message.typeCode.startsWith(SERIES) ? ref.start_at : context.at ? new Date(context.at) : undefined;
  const isSeries = message.typeCode.startsWith(SERIES);
  const priceText =
    !health && context.previous_price_cents !== undefined && context.new_price_cents !== undefined && context.previous_price_cents !== context.new_price_cents
      ? `Preço: de ${brl(context.previous_price_cents)} para ${brl(context.new_price_cents)}.`
      : undefined;
  const typeCode = message.typeCode === 'appointment_confirmed' && contact.pre_registered && (await isFirstNotice(db, message)) ? 'pre_registered_first_notice' : message.typeCode;
  const isPlaceAndNote = typeCode === 'appointment_confirmed' || typeCode === 'appointment_reminder';

  const entry = NOTIFICATION_CATALOG.find((e) => e.code === message.typeCode);
  if (!entry) throw new Error(`tipo de aviso fora do catálogo: ${message.typeCode}`);
  // A oferta com desconto usa os canais aceitos para aquele estabelecimento; os outros avisos, as preferências da pessoa.
  const chosen: readonly string[] = idle ? idle.channels : await new DbPreferencesStore(deps.spaces.global).get(consumerId, entry.group);
  // Sem o link para sair, SMS e e-mail com oferta não saem (REQ-FIL-041).
  const wants = (c: Channel) => chosen.includes(c) && Boolean(deps.senders[c]) && (!idle || c === 'push' || optOutUrl(c) !== undefined);
  const pushTokens = devices.filter((d) => d.channel === 'push').map((d) => d.address);
  const { allowedChannels } = selectChannels({
    group: entry.group,
    hasApp: pushTokens.length > 0,
    isScheduling: Boolean(appointmentId ?? offer),
    destinations: {
      ...(wants('push') ? { pushTokens } : {}),
      ...(wants('sms') ? { sms: contact.phone } : {}),
      ...(wants('email') && contact.email ? { email: contact.email, emailVerified: true } : {}),
    },
    whatsappEnabled: false,
  });
  const baseChannels: Channel[] = allowedChannels.filter((c): c is 'push' | 'sms' | 'email' => c !== 'inbox' && c !== 'whatsapp' && entry.allowedChannels.includes(c));
  if (wants('browser') && devices.some((d) => d.channel === 'browser')) baseChannels.splice(baseChannels[0] === 'push' ? 1 : 0, 0, 'browser');

  const [policyOrder, templateOverrides] = await Promise.all([
    loadActiveChannelPolicy(deps.spaces.global),
    loadActiveTemplates(deps.spaces.global, typeCode, 'pt-BR', deps.now?.() ?? new Date()),
  ]);
  const channels = applyChannelPolicy(baseChannels, policyOrder);

  return {
    contact,
    devices,
    channels,
    urgent: entry.urgent,
    deferUntil(from) {
      const until = smsResumesAt(from, settings.reminders, timezone);
      // Depois do atendimento (multa, por exemplo), o aviso continua valendo.
      const deadline = offer ? new Date(offer.expires_at) : isSeries ? undefined : ref?.start_at;
      return deadline && deadline > from && deadline <= until ? null : until;
    },
    compose(channel, manageUrl) {
      const short = channel === 'sms';
      const firstName = contact.name.split(' ')[0] ?? contact.name;
      const dateTime = when ? localDateTime(when, timezone) : undefined;
      const rendered = renderNotification({
        typeCode,
        channel: channel === 'browser' ? 'push' : channel,
        locale: 'pt-BR',
        variables: {
          consumerName: firstName,
          businessName,
          serviceName: typeCode === 'pre_registered_first_notice' ? (itemName ?? 'um horário') : `${itemName ?? 'seu atendimento'} (${businessName})`,
          ...(dateTime ? { dateTime } : {}),
          ...(idle ? { offerTitle: idleTitle(offer, timezone, deps.now?.() ?? new Date(), professionalName), offerPrice: idlePrice(idle) } : {}),
          ...(priceText ? { extraText: priceText } : idle ? { extraText: idleDeadline(offer, timezone, channel, deps.now?.() ?? new Date()) } : offer ? { extraText: offerNote(offer, timezone) } : {}),
          ...(context.remaining !== undefined ? { remainingSessions: context.remaining } : {}),
          ...(context.moderation ? { moderationText: moderationText(context.moderation, 'consumer') } : {}),
          // No SMS o link entra depois do corte, para nunca sair pela metade.
          ...(manageUrl && !short ? { manageUrl } : {}),
          ...(idle && channel === 'email' ? { unsubscribeUrl: optOutUrl('email') } : {}),
          ...(!idle && channel === 'email' && deps.links.unsubscribe && deps.unsubscribeSecret
            ? { unsubscribeUrl: `${deps.links.unsubscribe}/${signUnsubscribeLink({ consumerId, group: entry.group, channel: 'email' }, deps.unsubscribeSecret)}` }
            : {}),
        },
        ...(isPlaceAndNote && !short && branch?.address_full ? { address: branch.address_full } : {}),
        ...(isPlaceAndNote && !short && settings.shortNote ? { shortNote: settings.shortNote } : {}),
        ...(discreet ? { isDiscreetService: true } : {}),
        ...(health ? { isHealthCategory: true } : {}),
      });
      const lookupChannel = channel === 'browser' ? 'push' : channel;
      const override = templateOverrides.get(lookupChannel);
      const composed = override
        ? applyTemplateOverride(override, rendered, {
            name: firstName,
            consumerName: firstName,
            business: businessName,
            businessName,
            service: discreet ? `seu atendimento em ${businessName}` : (itemName ?? 'seu atendimento'),
            date: dateTime,
            dateTime,
            manage_url: manageUrl,
            address: branch?.address_full ?? undefined,
            note: settings.shortNote ?? undefined,
          })
        : rendered;
      if (!short || !manageUrl) return composed;
      // Os dois links da oferta entram inteiros, fora dos 160 caracteres do texto.
      if (idle) return { ...composed, text: `${composed.text} ${manageUrl} Sair: ${optOutUrl('sms')}` };
      const tail = ` ${manageUrl}`;
      return { ...composed, text: `${composed.text.slice(0, SMS_MAX - tail.length).trimEnd()}${tail}` };
    },
    async manageUrl() {
      if (isSeries) return deps.links.series;
      if (message.typeCode === 'care_consent_notice' && context.request_id && deps.ports.careConsentLink && deps.links.careConsent) {
        const issued = await deps.ports.careConsentLink(tenantId, context.request_id);
        return issued ? `${deps.links.careConsent}/${issued.token}` : undefined;
      }
      if (context.offer || REVIEW_TYPES.includes(message.typeCode)) return signedInUrl(deps, message);
      if (!ref || message.typeCode === 'appointment_cancelled') return undefined;
      const { token } = await new DbManageLinkStore(deps.spaces).issue({ tenantId, appointmentId: binToUuid(ref.appointment_id), consumerId, appointmentAt: ref.start_at });
      return `${deps.links.manage}/${token}`;
    },
  };
}

const offerPlace = (o: OfferContext): PlaceRef => ({ business_id: uuidToBin(o.business_id), branch_id: uuidToBin(o.branch_id), item_kind: o.item_kind, item_id: uuidToBin(o.item_id), start_at: new Date(o.starts[0]!) });

/** Outros horários do mesmo aviso e até quando aceitar, no fuso da filial. */
function offerNote(o: OfferContext, timezone: string): string {
  const others = o.starts.length - 1;
  const until = localDateTime(new Date(o.expires_at), timezone).slice(-5);
  return `${others > 0 ? `Há mais ${others} ${others === 1 ? 'horário' : 'horários'}. ` : ''}Aceite até ${until}.`;
}

const isOfferChannel = (c: string): c is OfferChannel => c === 'push' || c === 'sms' || c === 'email';

/** "Vaga hoje às 15:30 com Júlia", no fuso da filial. */
function idleTitle(o: OfferContext, timezone: string, now: Date, professionalName: string | null | undefined): string {
  const at = new Date(o.starts[0]!);
  const text = localDateTime(at, timezone);
  const [day, today, tomorrow] = [at, now, new Date(now.getTime() + 86_400_000)].map((d) => localDateTime(d, timezone).slice(0, 5));
  const when = day === today ? `hoje às ${text.slice(-5)}` : day === tomorrow ? `amanhã às ${text.slice(-5)}` : `em ${text}`;
  return `Vaga ${when}${professionalName ? ` com ${professionalName}` : ''}`;
}

const percent = (bps: number): string => `${String(bps / 100).replace('.', ',')}%`;
const idlePrice = (o: NonNullable<OfferContext['idle']>): string => (o.price_cents === null ? `com ${percent(o.discount_bps)} de desconto` : `por ${brl(o.price_cents)} (-${percent(o.discount_bps)})`);

/** Na central o aviso é lido depois: ali vale a hora do fim, e não quantos minutos faltavam no envio. */
function idleDeadline(o: OfferContext, timezone: string, channel: Channel | 'inbox', now: Date): string {
  const expires = new Date(o.expires_at);
  if (channel === 'inbox') return `Reserve até ${localDateTime(expires, timezone).slice(-5)}.`;
  return `Reserve em até ${Math.max(1, Math.floor((expires.getTime() - now.getTime()) / 60_000))} min.`;
}

async function isFirstNotice(db: Kysely<NotificationTenantDb>, message: ClaimedMessage): Promise<boolean> {
  const previous = await db
    .selectFrom('notification_message')
    .select('id')
    .where('recipient_id', '=', uuidToBin(message.consumerId))
    .where('state', '=', 'sent')
    .where('id', '!=', uuidToBin(message.id))
    .limit(1)
    .executeTakeFirst();
  return previous === undefined;
}

interface Attempt {
  readonly provider: string;
  readonly ok: boolean;
  readonly ref?: string | undefined;
  readonly reason?: string | undefined;
}

/** Tenta um canal e registra o resultado (REQ-NOT-060). `true` se algum destino do canal aceitou. */
async function sendBy(deps: DeliverDeps, db: Kysely<NotificationTenantDb>, message: ClaimedMessage, p: Prepared, channel: Channel, link: string | undefined): Promise<boolean> {
  const content = p.compose(channel, channel === 'sms' || channel === 'email' ? link : undefined);
  // O registro fica fora do `try` do provedor: um erro do banco não pode virar "canal recusou" e gerar outro envio.
  const attempts = await callProvider(deps, message, p, channel, content);
  for (const a of attempts) await recordDelivery(db, { messageId: message.id, channel, provider: a.provider, providerRef: a.ref, state: a.ok ? 'sent' : 'failed', failureReason: a.reason });
  return attempts.some((a) => a.ok);
}

async function callProvider(deps: DeliverDeps, message: ClaimedMessage, p: Prepared, channel: Channel, { subject, text, html }: { subject: string; text: string; html: string }): Promise<Attempt[]> {
  const { push, browser, sms, email } = deps.senders;
  const stores = new DeviceStore(deps.spaces.global);
  const guarded = async (provider: string, send: () => Promise<Attempt>): Promise<Attempt> => {
    try {
      return await send();
    } catch (err) {
      const reason = (err as { code?: string }).code ?? 'provider_error';
      log.warn({ message_id: message.id, channel, provider, reason }, 'canal recusou o aviso');
      return { provider, ok: false, reason };
    }
  };
  const out: Attempt[] = [];
  if (channel === 'push' && push) {
    const data = { type_code: message.typeCode, ...(message.appointmentId ? { appointment_id: message.appointmentId } : {}), ...(message.context.offer ? { offer_id: message.context.offer.offer_id } : {}) };
    for (const device of p.devices.filter((d) => d.channel === 'push')) {
      const a = await guarded('expo', async () => {
        const r = await push.send({ token: device.address, title: subject, body: text, data });
        return { provider: 'expo', ok: r.status === 'ok', ref: r.ticketId || undefined, reason: r.errorCode };
      });
      if (a.reason === 'DeviceNotRegistered') await stores.suspend('push', device.address, 'invalid_token');
      out.push(a);
    }
  } else if (channel === 'browser' && browser) {
    for (const device of p.devices.filter((d) => d.channel === 'browser')) {
      const a = await guarded('webpush', async () => {
        const r = await browser.send({ subscription: { endpoint: device.address, keys: { p256dh: device.keys.p256dh ?? '', auth: device.keys.auth ?? '' } }, title: subject, body: text });
        return { provider: 'webpush', ok: r.status === 'ok', reason: r.invalidSubscription ? 'invalid_subscription' : r.status === 'ok' ? undefined : 'provider_error' };
      });
      if (a.reason === 'invalid_subscription') await stores.suspend('browser', device.address, 'invalid_token');
      out.push(a);
    }
  } else if (channel === 'sms' && sms) {
    out.push(
      await guarded(sms.name, async () => {
        const r = await sms.send({ to: p.contact.phone, body: text, ref: message.id });
        return { provider: r.provider, ok: true, ref: r.providerMessageId };
      }),
    );
  } else if (channel === 'email' && email && p.contact.email) {
    const to = p.contact.email;
    out.push(await guarded(email.name, async () => ({ provider: email.name, ok: true, ref: (await email.send({ to, subject, text, html, ref: message.id })).id })));
  }
  return out;
}
