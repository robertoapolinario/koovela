import type { NotificationPorts } from '../clients/ports.ts';
import type { StaffPort } from '../clients/staff.ts';
import type { NotificationSpaces } from '../tenant-db.ts';
import type { Senders } from './senders.ts';

export interface DeliverDeps {
  readonly spaces: NotificationSpaces;
  readonly ports: NotificationPorts;
  /** Contatos da equipe; sem ele, o aviso à equipe volta para a fila. */
  readonly staff?: StaffPort | undefined;
  readonly senders: Senders;
  readonly links: {
    /** Base do link de gestão, sem barra no fim: `{base}/{token}`. */
    readonly manage: string;
    /** Página das séries do consumidor (ação "encerrar sem custo", D59). */
    readonly series: string;
    /** Base da tela de avaliar (W18), sem barra no fim: `{base}/{agendamento}`. */
    readonly review?: string | undefined;
    /** Base da vaga ofertada pela fila (C17/W19), sem barra no fim: `{base}/{oferta}`. */
    readonly offer?: string | undefined;
    /** Tela que sai das ofertas de um estabelecimento sem login (W20): o link assinado entra no fim. */
    readonly offerUnsubscribe?: string | undefined;
    /** Onde a equipe lê e responde as avaliações: painel (P24) e perfil do colaborador (KD5). */
    readonly staffReviews?: { readonly manager: string; readonly professional: string } | undefined;
    /** Base do link único de consentimento de anotações (W31, spec 020): `{base}/{token}`. */
    readonly careConsent?: string | undefined;
    /** Base da tela de clientes no painel (P11, spec 020). */
    readonly staffClients?: string | undefined;
    /** Consumo de avisos do negócio (P26b), no aviso de 80% da cota. */
    readonly staffUsage?: string | undefined;
    /** Base do descadastro; sem ela ou sem o segredo, o e-mail sai sem o link. */
    readonly unsubscribe?: string | undefined;
  };
  readonly unsubscribeSecret?: string | undefined;
  /** Assina o descadastro das ofertas (spec 014); sem ele, SMS e e-mail com oferta não saem. */
  readonly offerUnsubscribeSecret?: string | undefined;
  readonly now?: (() => Date) | undefined;
}

export type DeliverResult = 'sent' | 'inbox_only' | 'skipped' | 'retry' | 'deferred' | 'failed' | 'not_claimed';
