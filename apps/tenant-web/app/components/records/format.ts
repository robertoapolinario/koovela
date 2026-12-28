import type { ConsumerBaseItem } from '@koovela/sdk/care-notes';

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

/** Valor em reais; nulo é o que a API manda a quem não vê valores. */
export const formatCents = (value: ConsumerBaseItem['spend_12m_cents']): string => (value === null ? '—' : brl.format(value / 100));

export const formatDay = (iso: string | null, timeZone?: string): string =>
  iso ? new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', ...(timeZone ? { timeZone } : {}) }) : '—';
