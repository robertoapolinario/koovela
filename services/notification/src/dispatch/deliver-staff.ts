import type { Kysely } from 'kysely';
import type { NotificationTenantDb } from '../db.ts';
import type { StaffContact } from '../clients/staff.ts';
import { finishMessage, markSending, recordDelivery, retryMessage, type ClaimedMessage } from '../messages/messages.ts';
import { renderNotification } from '../templates/render.ts';
import { moderationText } from '../templates/review-moderation.ts';
import type { DeliverDeps, DeliverResult } from './deliver-types.ts';

/** Avisos cujo destinatário é uma pessoa da equipe, e não um consumidor. */
export const STAFF_TYPES: readonly string[] = ['review_low_rating', 'review_decision_staff', 'care_consent_revoked_staff', 'chargeback_opened', 'sms_quota_warning'];
/** Assunto de dinheiro do negócio: só o Proprietário recebe. */
const OWNER_TYPES: readonly string[] = ['chargeback_opened', 'sms_quota_warning'];

interface StaffEmail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/**
 * Aviso à equipe por e-mail. O contato é lido na hora do envio: quem saiu do negócio ou perdeu a filial depois do
 * evento não recebe. O push e a central da equipe dependem da 011 (issue 72).
 */
export async function deliverToStaff(deps: DeliverDeps, db: Kysely<NotificationTenantDb>, tenantId: string, message: ClaimedMessage, now: Date, warn: (err: unknown) => void): Promise<DeliverResult> {
  const retry = async (): Promise<DeliverResult> => ((await retryMessage(db, message, now)) === 'queued' ? 'retry' : 'failed');
  let mail: StaffEmail | null;
  try {
    mail = await prepare(deps, tenantId, message);
  } catch (err) {
    warn(err);
    return retry();
  }
  const provider = deps.senders.email;
  if (!mail || !provider) {
    await finishMessage(db, message.id, 'skipped');
    return 'skipped';
  }
  if (!(await markSending(db, message, now))) return 'not_claimed';
  const sent = await provider.send({ ...mail, ref: message.id }).then(
    ({ id }) => ({ state: 'sent' as const, providerRef: id }),
    (err: unknown) => {
      warn(err);
      return { state: 'failed' as const, failureReason: (err as { code?: string }).code ?? 'provider_error' };
    },
  );
  await recordDelivery(db, { messageId: message.id, channel: 'email', provider: provider.name, ...sent });
  if (sent.state === 'failed') return retry();
  await finishMessage(db, message.id, 'sent');
  return 'sent';
}

async function prepare(deps: DeliverDeps, tenantId: string, message: ClaimedMessage): Promise<StaffEmail | null> {
  const { branch_id: branchId, professional_id: professionalId, business_id: businessId } = message.context;
  if (!deps.staff || (!branchId && !businessId && message.typeCode !== 'chargeback_opened')) {
    throw new Error('aviso à equipe sem a filial ou sem a configuração');
  }
  const businesses = await deps.ports.businesses(tenantId);
  const business = businessId
    ? businesses.find((b) => b.business_id === businessId)
    : branchId
      ? businesses.find((b) => b.branches.some((x) => x.branch_id === branchId))
      : businesses[0];
  const lookupBranch = branchId ?? business?.branches[0]?.branch_id ?? businessId ?? business?.business_id;
  if (!lookupBranch) return null;
  const recipients = await deps.staff.recipients({ tenantId, branchId: lookupBranch, professionalId: professionalId ?? null });
  // `consumerId` é a coluna do destinatário; aqui, a pessoa da equipe.
  const contact = recipients.find((r) => r.person_id === message.consumerId);
  if (!contact) return null;
  if (OWNER_TYPES.includes(message.typeCode) && contact.role !== 'owner') return null;
  const manageUrl =
    message.typeCode === 'care_consent_revoked_staff'
      ? deps.links.staffClients ?? deps.links.staffReviews?.manager
      : message.typeCode === 'chargeback_opened'
        ? deps.links.staffReviews?.manager
        : message.typeCode === 'sms_quota_warning'
          ? deps.links.staffUsage
          : deps.links.staffReviews
            ? reviewsUrl(deps.links.staffReviews, contact)
            : undefined;
  const extraText =
    message.typeCode === 'chargeback_opened'
      ? chargebackExtraText(message.context, business?.branches[0]?.timezone ?? 'America/Sao_Paulo')
      : message.typeCode === 'sms_quota_warning' && message.context.sms_quota
        ? `Foram ${message.context.sms_sent ?? 0} de ${message.context.sms_quota} SMS.`
        : undefined;
  const mail = renderNotification({
    typeCode: message.typeCode,
    channel: 'email',
    locale: 'pt-BR',
    variables: {
      ...(business?.name ? { businessName: business.name } : {}),
      ...(extraText ? { extraText } : {}),
      ...(message.context.moderation ? { moderationText: moderationText(message.context.moderation, 'staff') } : {}),
      ...(manageUrl ? { manageUrl } : {}),
    },
  });
  return { to: contact.email, ...mail };
}

function chargebackExtraText(ctx: ClaimedMessage['context'], timezone: string): string {
  const parts: string[] = [];
  if (ctx.amount_cents) {
    const cents = BigInt(ctx.amount_cents);
    parts.push(`Valor contestado: R$ ${cents / 100n},${String(cents % 100n).padStart(2, '0')}.`);
  }
  if (ctx.due_at) {
    const formatted = new Intl.DateTimeFormat('pt-BR', { timeZone: timezone, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(ctx.due_at));
    parts.push(`Prazo para resposta: ${formatted}.`);
  }
  if (ctx.reason_code) parts.push(`Código: ${ctx.reason_code}.`);
  return parts.join(' ');
}

/** O colaborador responde pelo perfil dele; o Proprietário e o Gerente, pelo painel. */
const reviewsUrl = (links: NonNullable<DeliverDeps['links']['staffReviews']>, contact: StaffContact): string => (contact.role === 'professional' ? links.professional : links.manager);
