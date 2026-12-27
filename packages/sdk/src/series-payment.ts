import { grantRecurringCardConsent, listConsumerBalances, listMyBalances, listSavedCards } from './generated/payments/client.ts';
import type { Series } from './generated/series/client.ts';

/** Formas de pagar as próximas vezes de uma série (spec 013, T048), iguais no app (C14, C12) e na web (W16, W11). */
export interface SeriesPackage {
  readonly account_id: string;
  readonly name: string;
  readonly available: number;
}
export interface SeriesCard {
  readonly card_id?: string;
  readonly brand: string;
  readonly last4: string;
  readonly consent_recurring_at?: string | null;
}
export type SeriesPaymentChoice =
  | { readonly payment_mode: 'package'; readonly package_account_id: string }
  | { readonly payment_mode: 'deposit_per_occurrence'; readonly authorize_auto_charge: boolean }
  | { readonly payment_mode: 'on_site' };

export type RecurringConsentResult =
  | { readonly ok: true; readonly consent_recurring_at: string }
  | { readonly ok: false; readonly code?: string; readonly detail?: string };

/** Todos os pacotes do cliente no estabelecimento, inclusive os sem sessão; vazio quando a consulta falha. */
export async function loadSeriesPackages(businessSlug: string, fallbackName: string): Promise<readonly SeriesPackage[]> {
  if (!businessSlug) return [];
  const r = await listMyBalances(businessSlug).catch(() => undefined);
  if (r?.status !== 200 || !Array.isArray(r.data?.items)) return [];
  const now = Date.now();
  return r.data.items.map((b) => ({
    account_id: b.account_id,
    name: b.package_name ?? fallbackName,
    available: b.expires_at && Date.parse(b.expires_at) <= now ? 0 : b.available,
  }));
}

/** Pacotes de um cliente para a equipe usar na criação da série (P06-new; T090 / REQ-SER-004). */
export async function loadConsumerPackages(consumerId: string, fallbackName: string): Promise<readonly SeriesPackage[]> {
  if (!consumerId) return [];
  const r = await listConsumerBalances(consumerId).catch(() => undefined);
  if (r?.status !== 200 || !Array.isArray(r.data?.items)) return [];
  const now = Date.now();
  return r.data.items.map((b) => ({
    account_id: b.account_id,
    name: b.package_name ?? fallbackName,
    available: b.expires_at && Date.parse(b.expires_at) <= now ? 0 : b.available,
  }));
}

/** Cartões não vencidos do consumidor; autorizados para recorrência mais recentes vêm primeiro. */
export async function loadSeriesCards(): Promise<readonly SeriesCard[]> {
  const r = await listSavedCards().catch(() => undefined);
  if (r?.status !== 200 || !Array.isArray(r.data?.cards)) return [];
  return r.data.cards
    .filter((c) => !c.is_expired)
    .sort((a, b) => {
      const ta = a.consent_recurring_at ? Date.parse(a.consent_recurring_at) : 0;
      const tb = b.consent_recurring_at ? Date.parse(b.consent_recurring_at) : 0;
      return tb - ta;
    })
    .map((c) => ({
      card_id: c.card_id,
      brand: c.brand,
      last4: c.last4,
      consent_recurring_at: c.consent_recurring_at ?? null,
    }));
}

/** Cartão que o servidor cobra: válido e com a autorização recorrente mais recente (012, `findRecurringConsent`). */
export async function loadSeriesCard(): Promise<SeriesCard | null> {
  const cards = await loadSeriesCards();
  const card = cards.find((c) => Boolean(c.consent_recurring_at));
  return card ?? null;
}

/** Autoriza cobrança recorrente de série num cartão já salvo (012, T089 / REQ-PAG-024 / REQ-SER-003). */
export async function authorizeCardForRecurring(cardId: string): Promise<RecurringConsentResult> {
  try {
    const r = await grantRecurringCardConsent(cardId);
    if (r.status === 200) {
      return { ok: true, consent_recurring_at: r.data.consent_recurring_at };
    }
    const problem = r.data as unknown as { code?: string; detail?: string } | undefined;
    return {
      ok: false,
      ...(problem?.code ? { code: problem.code } : {}),
      ...(problem?.detail ? { detail: problem.detail } : {}),
    };
  } catch {
    return { ok: false };
  }
}

/** Vezes já passadas, para o "4 de 10 sessões"; nulo quando a série não termina por quantidade. */
export function seriesProgress(series: Series, now = Date.now()): { readonly done: number; readonly times: number } | null {
  if (series.rule?.ends !== 'after_n' || !series.rule.after_n) return null;
  const done = series.occurrences.reduce((max, o) => (o.planned_start && Date.parse(o.planned_start) <= now ? Math.max(max, o.sequence ?? 0) : max), 0);
  return { done, times: series.rule.after_n };
}
