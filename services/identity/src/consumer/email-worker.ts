import type { Kysely, Transaction } from 'kysely';
import type { EmailMessage, EmailSender } from '@koovela/platform-email';
import { createEnvelope, enqueue, newId, type Envelope, type Topology } from '@koovela/platform-outbox';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { EMAIL_EXCHANGE, EMAIL_SEND_EVENT, EMAIL_TO_AAD, EMAIL_TOKEN_AAD } from './stage2.ts';

/**
 * E-mails do `identity` no `workers` (spec 003, T035/T051/T053): fila `identity.email.send` (com
 * DLQ). Confirmação de e-mail (link de 24 h), aviso de bloqueio e convite de equipe (link de 7 dias).
 * Destinatário e token vão cifrados na fila; nada do conteúdo vai para log.
 */
export const EMAIL_NOTICE_EVENT = 'identity.email.notice_requested.v1';
export const EMAIL_DETAILS_AAD = 'identity.email.details';
export const emailSendTopology: Topology = { exchange: EMAIL_EXCHANGE, queue: 'identity.email.send', bindings: [EMAIL_SEND_EVENT, EMAIL_NOTICE_EVENT], dlq: 'identity.email.send.dlq' };

export type NoticeTemplate = 'lockout' | 'invitation' | 'admin_activation' | 'support_opened' | 'staff_signup' | 'staff_signup_existing' | 'onboarding_ready';

export interface EmailWorkerDeps {
  readonly crypto: (db: Kysely<IdentityDb>) => Promise<IdentityCrypto>;
  readonly email: () => EmailSender;
  /** Bases das webs: `https://app.koovela.com` e `https://painel.koovela.com`. */
  readonly links: () => { readonly consumer: string; readonly staff: string; readonly admin?: string };
}

export function confirmLink(base: string, token: string): string {
  return `${base.replace(/\/$/, '')}/confirmar-email?token=${encodeURIComponent(token)}`;
}
export function signupLink(base: string, token: string): string {
  return `${base.replace(/\/$/, '')}/confirmar-conta?token=${encodeURIComponent(token)}`;
}
export function invitationLink(base: string, token: string): string {
  return `${base.replace(/\/$/, '')}/convite?token=${encodeURIComponent(token)}`;
}

/** Pede um aviso por e-mail na mesma transação da mudança. */
export async function requestNoticeIn(trx: Transaction<IdentityDb>, crypto: IdentityCrypto, input: { readonly template: NoticeTemplate; readonly to: string; readonly token?: string; readonly details?: string }): Promise<void> {
  const env = createEnvelope({
    event_type: EMAIL_NOTICE_EVENT,
    data: {
      template: input.template,
      to_ciphertext: crypto.seal(EMAIL_TO_AAD, input.to),
      ...(input.token ? { token_ciphertext: crypto.seal(EMAIL_TOKEN_AAD, input.token) } : {}),
      ...(input.details ? { details_ciphertext: crypto.seal(EMAIL_DETAILS_AAD, input.details) } : {}),
    },
    correlation_id: newId(),
    actor: { type: 'system', id: DOMAIN },
    tenant_id: null,
  });
  await enqueue(trx, DOMAIN, EMAIL_EXCHANGE, env);
}

function compose(template: NoticeTemplate, link: string | undefined, details?: string): Pick<EmailMessage, 'subject' | 'text'> {
  if (template === 'support_opened') {
    const [until, justification] = (details ?? '|').split('|');
    const when = until ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(until)) : '';
    return {
      subject: 'O suporte da Koovela abriu uma sessão no seu estabelecimento',
      text: `Uma pessoa do suporte da Koovela abriu uma sessão de atendimento no seu painel, válida até ${when}.\n\nMotivo informado: ${justification ?? ''}\n\nVocê vê a sessão e tudo o que for feito nela em Configurações › Sessões de suporte, e pode encerrá-la a qualquer momento.`,
    };
  }
  if (template === 'lockout') {
    return {
      subject: 'Sua conta na Koovela foi bloqueada por 15 minutos',
      text: 'Houve 10 tentativas seguidas de entrar com senha errada na sua conta da Koovela. Por segurança, o acesso ficou bloqueado por 15 minutos.\n\nSe não foi você, troque a senha assim que o bloqueio acabar e fale com o suporte.',
    };
  }
  if (template === 'staff_signup') {
    return {
      subject: 'Confirme seu e-mail para criar a conta na Koovela',
      text: `Recebemos um pedido para criar uma conta de equipe na Koovela com este e-mail. Para confirmar e continuar o cadastro do seu negócio, abra o link abaixo (vale por 7 dias e uma única vez):\n\n${link ?? ''}\n\nSe não foi você, ignore esta mensagem: sem a confirmação, nenhuma conta é criada.`,
    };
  }
  if (template === 'onboarding_ready') {
    return {
      subject: 'Sua conta na Koovela está pronta',
      text: `Terminamos de preparar a sua conta. Entre no painel para continuar a configuração do seu negócio:\n\n${link ?? ''}\n\nSe não foi você que pediu, fale com o suporte.`,
    };
  }
  if (template === 'staff_signup_existing') {
    return {
      subject: 'Você já tem uma conta na Koovela',
      text: `Recebemos um pedido para criar uma conta de equipe na Koovela com este e-mail, mas ele já tem conta. Para continuar, entre pelo painel com a sua senha:\n\n${link ?? ''}\n\nSe esqueceu a senha ou não fez este pedido, fale com o suporte.`,
    };
  }
  if (template === 'admin_activation') {
    return {
      subject: 'Ative sua conta da Gestão Koovela',
      text: `Uma conta da Gestão Koovela foi criada para você. Para ativá-la, defina a senha e cadastre o segundo fator pelo link abaixo (vale por 72 horas e uma única vez):\n\n${link ?? ''}\n\nSe não esperava esta conta, avise o time de SRE.`,
    };
  }
  return {
    subject: 'Você foi convidado para a equipe na Koovela',
    text: `Você recebeu um convite para entrar na equipe de um estabelecimento na Koovela. Para aceitar, abra o link abaixo (vale por 7 dias e uma única vez):\n\n${link ?? ''}\n\nSe não esperava este convite, ignore esta mensagem.`,
  };
}

export function emailSendConsumer(deps: EmailWorkerDeps) {
  return {
    topology: emailSendTopology,
    async handle(db: Kysely<IdentityDb>, env: Envelope): Promise<string> {
      const d = env.data as { kind?: unknown; template?: unknown; to_ciphertext?: unknown; token_ciphertext?: unknown; details_ciphertext?: unknown };
      if (typeof d.to_ciphertext !== 'string') return 'ignored';
      const crypto = await deps.crypto(db);
      const to = crypto.open(EMAIL_TO_AAD, d.to_ciphertext);
      const token = typeof d.token_ciphertext === 'string' ? crypto.open(EMAIL_TOKEN_AAD, d.token_ciphertext) : undefined;
      if (env.event_type === EMAIL_NOTICE_EVENT) {
        if (!['lockout', 'invitation', 'admin_activation', 'support_opened', 'staff_signup', 'staff_signup_existing', 'onboarding_ready'].includes(String(d.template))) return 'ignored';
        const details = typeof d.details_ciphertext === 'string' ? crypto.open(EMAIL_DETAILS_AAD, d.details_ciphertext) : undefined;
        const links = deps.links();
        const link =
          d.template === 'staff_signup_existing' || d.template === 'onboarding_ready'
            ? `${links.staff.replace(/\/$/, '')}/entrar`
            : !token
              ? undefined
              : d.template === 'invitation'
                ? invitationLink(links.staff, token)
                : d.template === 'staff_signup'
                  ? signupLink(links.staff, token)
                  : d.template === 'admin_activation'
                    ? `${(links.admin ?? links.staff).replace(/\/$/, '')}/ativar?token=${encodeURIComponent(token)}`
                    : undefined;
        await deps.email().send({ to, ...compose(d.template as NoticeTemplate, link, details), ref: env.event_id });
        return 'sent';
      }
      if ((d.kind !== 'consumer' && d.kind !== 'staff') || !token) return 'ignored';
      const link = confirmLink(deps.links()[d.kind], token);
      await deps.email().send({
        to,
        subject: 'Confirme seu e-mail na Koovela',
        text: `Olá! Para confirmar este e-mail na Koovela, abra o link abaixo (vale por 24 horas e uma única vez):\n\n${link}\n\nSe não foi você, ignore esta mensagem.`,
        ref: env.event_id,
      });
      return 'sent';
    },
  };
}
