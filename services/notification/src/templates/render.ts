import { z } from 'zod';
import type { NotificationChannel } from '../../seeds/catalog.js';

const VariablesSchema = z.object({
  consumerName: z.string().min(1).optional(),
  businessName: z.string().min(1).optional(),
  serviceName: z.string().min(1).optional(),
  dateTime: z.string().min(1).optional(),
  manageUrl: z.string().url().optional(),
  unsubscribeUrl: z.string().url().optional(),
  priceCents: z.number().int().nonnegative().optional(),
  extraText: z.string().max(160).optional(),
});

export type RenderVariables = z.infer<typeof VariablesSchema>;

export interface RenderInput {
  typeCode: string;
  channel: NotificationChannel;
  locale: 'pt-BR';
  variables: RenderVariables;
  shortNote?: string;
  isDiscreetService?: boolean;
  isHealthCategory?: boolean;
}

export interface RenderedNotification {
  subject: string;
  text: string;
  html: string;
}

const SMS_MAX_CHARS = 160;

export function renderNotification(input: RenderInput): RenderedNotification {
  const vars = VariablesSchema.parse(input.variables);
  const business = vars.businessName ?? 'Koovela';
  const serviceLabel = input.isDiscreetService
    ? `seu atendimento em ${business}`
    : (vars.serviceName ?? 'seu atendimento');
  const datePart = vars.dateTime ? ` em ${vars.dateTime}` : '';
  const managePart = vars.manageUrl ? ` Gerenciar: ${vars.manageUrl}` : '';
  const notePart = input.shortNote ? ` (${input.shortNote.slice(0, 60)})` : '';

  let subject = `Aviso de ${business}`;
  let body = `${vars.consumerName ? `${vars.consumerName}, ` : ''}${serviceLabel}${datePart}.${notePart}${managePart}`;

  if (input.typeCode === 'appointment_confirmed') {
    subject = `Agendamento confirmado — ${business}`;
    body = `${vars.consumerName ?? 'Olá'}, confirmado: ${serviceLabel}${datePart}.${notePart}${managePart}`;
  } else if (input.typeCode === 'appointment_reminder') {
    subject = `Lembrete de agendamento — ${business}`;
    body = `Lembrete: ${serviceLabel}${datePart}.${notePart}${managePart}`;
  } else if (input.typeCode === 'appointment_cancelled') {
    subject = `Agendamento cancelado — ${business}`;
    body = `Cancelado: ${serviceLabel}${datePart}.${managePart}`;
  } else if (input.typeCode === 'pre_registered_first_notice') {
    subject = `${business} usa a Koovela`;
    body = `${business} agendou ${serviceLabel}${datePart} pela Koovela.${managePart}`;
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
