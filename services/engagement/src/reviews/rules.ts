/** Regras da avaliação que valem para o envio, a edição e o pedido (spec 016, história 1). */

const DAY = 24 * 3_600_000;

export const COMPLETED = 'CONCLUIDO';

/** Prazo para avaliar e editar (REQ-AVA-002/004). */
export const REVIEW_WINDOW_MS = 14 * DAY;
/** Publicação 48 h depois do envio, com ou sem resposta (REQ-AVA-010). */
export const PUBLISH_DELAY_MS = 48 * 3_600_000;
/** A resposta do estabelecimento pode ser editada por 24 h (REQ-AVA-020). */
export const REPLY_EDIT_MS = DAY;
/** A média só aparece a partir de 5 avaliações, das publicadas nos últimos 12 meses (REQ-AVA-012/013). */
export const MIN_REVIEWS_FOR_AVERAGE = 5;
export function twelveMonthsBefore(now: Date): Date {
  const d = new Date(now);
  d.setUTCFullYear(d.getUTCFullYear() - 1);
  return d;
}
export const averageX10 = (sum: number, count: number): number | null => (count < MIN_REVIEWS_FOR_AVERAGE ? null : Math.round((sum * 10) / count));

/** Pedido 2 h depois da conclusão e um único lembrete no 3º dia (REQ-AVA-002). */
export const REQUEST_DELAY_MS = 2 * 3_600_000;
export const REMINDER_DELAY_MS = 3 * DAY;
/** Em série, um pedido a cada 5 ocorrências concluídas (REQ-AVA-005). */
export const SERIES_REQUEST_EVERY = 5;

export const REVIEW_TAGS = ['result', 'punctuality', 'service', 'ambience', 'hygiene', 'fair_price'] as const;
export type ReviewTag = (typeof REVIEW_TAGS)[number];

/** "Editada" só quando o autor mudou a avaliação depois da resposta: quem lê precisa saber que ela respondia a outro texto. */
export const editedAfterReply = (editedAt: Date | null, repliedAt: Date | null): boolean => editedAt !== null && repliedAt !== null && editedAt > repliedAt;

/** "Preço justo" não aparece em saúde (REQ-AVA-003; D66). */
export const tagsFor = (health: boolean): readonly ReviewTag[] => (health ? REVIEW_TAGS.filter((tag) => tag !== 'fair_price') : REVIEW_TAGS);

export const ANONYMOUS_AUTHOR = 'cliente Koovela';

/** Primeiro nome e inicial do sobrenome ("Ana S."), ou "cliente Koovela" (REQ-AVA-014). */
export function authorDisplay(name: string, showFirstName: boolean): string {
  const parts = name.trim().split(/\s+/u).filter(Boolean);
  const first = parts[0];
  if (!showFirstName || !first) return ANONYMOUS_AUTHOR;
  const last = parts.length > 1 ? parts.at(-1) : undefined;
  const initial = last ? [...last][0]?.toLocaleUpperCase('pt-BR') : undefined;
  return initial ? `${first.slice(0, 100)} ${initial}.` : first.slice(0, 100);
}

/** Mês do atendimento no fuso da filial, `AAAA-MM`: é o único dado de data que o público vê. */
export function serviceMonth(startAt: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit' }).formatToParts(startAt);
  const p = (type: string) => parts.find((x) => x.type === type)?.value ?? '';
  return `${p('year')}-${p('month')}`;
}
