import { z } from 'zod';
import type { NotificationChannel } from '../../seeds/catalog.ts';

const VariablesSchema = z.object({
  consumerName: z.string().min(1).optional(),
  businessName: z.string().min(1).optional(),
  serviceName: z.string().min(1).optional(),
  dateTime: z.string().min(1).optional(),
  manageUrl: z.string().url().optional(),
  unsubscribeUrl: z.string().url().optional(),
  priceCents: z.number().int().nonnegative().optional(),
  extraText: z.string().max(160).optional(),
  /** Oferta de horário ocioso: quando e com quem, e o preço ou o desconto. */
  offerTitle: z.string().min(1).max(200).optional(),
  offerPrice: z.string().min(1).max(60).optional(),
  /** Retenção ou decisão da moderação, com o motivo (até 1000 caracteres). */
  moderationText: z.string().max(1300).optional(),
  /** Sessões restantes do pacote a vencer (spec 011 T064). */
  remainingSessions: z.number().int().nonnegative().optional(),
});

export type RenderVariables = z.infer<typeof VariablesSchema>;

export interface RenderInput {
  typeCode: string;
  channel: NotificationChannel;
  locale: 'pt-BR';
  variables: RenderVariables;
  /** Nota do tenant, até 140 caracteres (REQ-NOT-032). */
  shortNote?: string;
  /** Endereço da filial (REQ-NOT-011); quem chama não o manda no SMS. */
  address?: string;
  isDiscreetService?: boolean;
  isHealthCategory?: boolean;
}

export interface RenderedNotification {
  subject: string;
  text: string;
  html: string;
}

const SMS_MAX_CHARS = 160;

/** Avisos das séries recorrentes (spec 013, T045): sem nome do serviço nem dado pessoal. */
const SERIES_TEMPLATES: Readonly<Record<string, { readonly subject: string; readonly body: string }>> = {
  series_created: { subject: 'Série criada', body: 'Sua série de horários em {business} foi criada.' },
  series_rule_changed: { subject: 'Série alterada', body: 'Os horários da sua série em {business} mudaram.' },
  series_paused: { subject: 'Série pausada', body: 'Sua série de horários em {business} foi pausada.' },
  series_resumed: { subject: 'Série retomada', body: 'Sua série de horários em {business} foi retomada.' },
  series_paused_for_no_shows: { subject: 'Série pausada por faltas', body: 'Sua série em {business} foi pausada por faltas seguidas, e os próximos horários foram liberados. Fale com o estabelecimento para retomar.' },
  series_awaiting_payment: { subject: 'Série aguardando pagamento', body: 'Falta a forma de pagamento da sua série em {business}. Escolha como pagar as próximas vezes para continuar.' },
  series_ended: { subject: 'Série encerrada', body: 'Sua série de horários em {business} foi encerrada.' },
  series_professional_transferred: { subject: 'Troca de profissional na série', body: 'O profissional da sua série em {business} mudou.' },
  series_occurrence_in_conflict: { subject: 'Escolha outro horário', body: 'O horário de {date} da sua série em {business} não está disponível. Escolha uma alternativa.' },
  series_occurrence_skipped: { subject: 'Uma vez da série foi pulada', body: 'A vez de {date} da sua série em {business} foi pulada, sem custo.' },
  series_deposit_declined: { subject: 'Sinal não cobrado', body: 'Não conseguimos cobrar no seu cartão o sinal de {date} em {business}. Sem o sinal, o horário será liberado em breve.' },
  series_price_change_notice: { subject: 'Mudança na sua série', body: 'As condições da sua série em {business} mudam a partir de {date}. Antes da primeira vez com as novas condições, você pode encerrar a série sem custo.' },
};

/** Avisos de avaliação (spec 016): sem o nome do serviço, que pode ser discreto ou de saúde, nem o texto da avaliação ou da resposta. */
const REVIEW_TEMPLATES: Readonly<Record<string, { readonly subject: string; readonly body: string; readonly action: string }>> = {
  review_request: { subject: 'Como foi o atendimento?', body: 'Conte como foi o seu atendimento em {business}. Leva poucos segundos.', action: 'Avaliar' },
  review_request_reminder: { subject: 'Ainda dá tempo de avaliar', body: 'Você ainda pode avaliar o seu atendimento em {business}.', action: 'Avaliar' },
  review_reply: { subject: 'Resposta à sua avaliação', body: '{business} respondeu à sua avaliação.', action: 'Ver a resposta' },
  review_low_rating: { subject: 'Avaliação com nota baixa', body: '{business} recebeu uma avaliação de 1 ou 2 estrelas.', action: 'Ver e responder' },
  review_held: { subject: 'Sua avaliação está em análise', body: '{moderation}', action: 'Ver a avaliação' },
  review_decision: { subject: 'Decisão sobre a sua avaliação', body: '{moderation}', action: 'Ver a avaliação' },
  review_decision_staff: { subject: 'Decisão sobre uma avaliação', body: '{moderation}', action: 'Ver as avaliações' },
  care_consent_notice: { subject: 'Permissão para anotações', body: '{business} pediu sua permissão para registrar anotações sobre seus atendimentos.', action: 'Responder' },
  care_consent_revoked_staff: { subject: 'Consentimento de anotações revogado', body: 'Um cliente deixou de permitir anotações em {business}. Novas anotações estão bloqueadas.', action: 'Ver clientes' },
};

export function renderNotification(input: RenderInput): RenderedNotification {
  const vars = VariablesSchema.parse(input.variables);
  const business = vars.businessName ?? 'Koovela';
  const serviceLabel = input.isDiscreetService
    ? `seu atendimento em ${business}`
    : (vars.serviceName ?? 'seu atendimento');
  const datePart = vars.dateTime ? ` em ${vars.dateTime}` : '';
  const managePart = vars.manageUrl ? ` Gerenciar: ${vars.manageUrl}` : '';
  const notePart = input.shortNote ? ` (${input.shortNote.slice(0, input.channel === 'sms' ? 60 : 140)})` : '';
  const addressPart = input.address ? ` Endereço: ${input.address}.` : '';

  let subject = `Aviso de ${business}`;
  let body = `${vars.consumerName ? `${vars.consumerName}, ` : ''}${serviceLabel}${datePart}.${addressPart}${notePart}${managePart}`;

  if (input.typeCode === 'appointment_confirmed') {
    subject = `Agendamento confirmado — ${business}`;
    body = `${vars.consumerName ?? 'Olá'}, confirmado: ${serviceLabel}${datePart}.${addressPart}${notePart}${managePart}`;
  } else if (input.typeCode === 'appointment_reminder') {
    subject = `Lembrete de agendamento — ${business}`;
    body = `Lembrete: ${serviceLabel}${datePart}.${addressPart}${notePart}${managePart}`;
  } else if (input.typeCode === 'appointment_cancelled') {
    subject = `Agendamento cancelado — ${business}`;
    body = `Cancelado: ${serviceLabel}${datePart}.${managePart}`;
  } else if (input.typeCode === 'appointment_rescheduled') {
    subject = `Agendamento remarcado — ${business}`;
    body = `Remarcado: ${serviceLabel}${datePart}.${managePart}`;
  } else if (input.typeCode === 'appointment_professional_changed') {
    subject = `Troca de profissional — ${business}`;
    body = `O profissional do seu agendamento mudou: ${serviceLabel}${datePart}.${managePart}`;
  } else if (SERIES_TEMPLATES[input.typeCode]) {
    const template = SERIES_TEMPLATES[input.typeCode] as { subject: string; body: string };
    subject = `${template.subject} — ${business}`;
    body = template.body.replaceAll('{business}', business).replaceAll('{date}', vars.dateTime ?? 'a próxima vez') + (vars.extraText ? ` ${vars.extraText}` : '') + managePart;
  } else if (REVIEW_TEMPLATES[input.typeCode]) {
    const template = REVIEW_TEMPLATES[input.typeCode] as { subject: string; body: string; action: string };
    subject = `${template.subject} — ${business}`;
    // Função na troca: o motivo é texto livre e pode ter "$".
    body = template.body.replaceAll('{business}', business).replace('{moderation}', () => vars.moderationText ?? '') + (vars.manageUrl ? ` ${template.action}: ${vars.manageUrl}` : '');
  } else if (input.typeCode === 'waitlist_slot_available') {
    subject = `Abriu uma vaga para você — ${business}`;
    body = `Abriu uma vaga: ${serviceLabel}${datePart}.${vars.extraText ? ` ${vars.extraText}` : ''}${vars.manageUrl ? ` Reservar: ${vars.manageUrl}` : ''}`;
  } else if (input.typeCode === 'idle_slot_offer') {
    const title = vars.offerTitle ?? 'Vaga com desconto';
    subject = input.channel === 'email' ? `${title} — ${business}` : title;
    // O título não aparece no SMS.
    body = `${input.channel === 'sms' ? `${title}. ` : ''}${serviceLabel}${vars.offerPrice ? ` ${vars.offerPrice}` : ''}.${vars.extraText ? ` ${vars.extraText}` : ''}${vars.manageUrl ? ` Reservar: ${vars.manageUrl}` : ''}`;
  } else if (input.typeCode === 'package_balance_expiring') {
    const count = vars.remainingSessions;
    const countText = count === 1 ? '1 sessão restante' : count !== undefined ? `${count} sessões restantes` : 'sessões restantes';
    subject = `Suas sessões estão vencendo — ${business}`;
    body = `Você tem ${countText} em ${business}${vars.dateTime ? `, com validade até ${vars.dateTime}` : ''}.${managePart}`;
  } else if (input.typeCode === 'chargeback_opened') {
    subject = `Contestação de pagamento recebida — ${business}`;
    body = `Um pagamento em ${business} recebeu uma contestação (chargeback).${vars.extraText ? ` ${vars.extraText}` : ''}${managePart}`;
  } else if (input.typeCode === 'sms_quota_warning') {
    subject = `SMS do mês perto do limite — ${business}`;
    body = `${business} já usou 80% da cota de SMS deste mês.${vars.extraText ? ` ${vars.extraText}` : ''}${vars.manageUrl ? ` Ver o consumo: ${vars.manageUrl}` : ''}`;
  } else if (input.typeCode === 'pre_registered_first_notice') {
    subject = `${business} usa a Koovela`;
    body = `${business} agendou ${serviceLabel}${datePart} pela Koovela.${addressPart}${managePart}`;
  } else if (vars.extraText) {
    body = vars.extraText;
  }

  // Health category never includes price (REQ-NOT-033, SC-007)
  if (!input.isHealthCategory && vars.priceCents !== undefined && input.channel === 'email') {
    const formatted = (vars.priceCents / 100).toFixed(2).replace('.', ',');
    body += ` Valor: R$ ${formatted}.`;
  }

  const text =
    input.channel === 'sms' || input.channel === 'whatsapp'
      ? body.slice(0, SMS_MAX_CHARS)
      : body;

  let html = '';
  if (input.channel === 'email') {
    const unsubscribeBlock = vars.unsubscribeUrl
      ? `<p style="font-size:12px;color:#666666;margin-top:16px;"><a href="${escapeHtml(vars.unsubscribeUrl)}">Descadastrar</a></p>`
      : '';
    html = `<!doctype html><html><body style="font-family:sans-serif;margin:0;padding:24px;background:#ffffff;"><div style="max-width:600px;margin:0 auto;"><h1 style="font-size:16px;color:#111111;margin:0 0 12px;">${escapeHtml(subject)}</h1><p style="font-size:14px;color:#333333;margin:0;white-space:pre-line;">${escapeHtml(text)}</p>${unsubscribeBlock}</div></body></html>`;
  }

  return { subject, text, html };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
