import { listMyBalances, listSavedCards } from './generated/payments/client.ts';
import type { Series } from './generated/series/client.ts';

/** Formas de pagar as próximas vezes de uma série (spec 013, T048), iguais no app (C14, C12) e na web (W16, W11). */
export interface SeriesPackage {
  readonly account_id: string;
  readonly name: string;
  readonly available: number;
}
export interface SeriesCard {
  readonly brand: string;
  readonly last4: string;
}
export type SeriesPaymentChoice =
  | { readonly payment_mode: 'package'; readonly package_account_id: string }
  | { readonly payment_mode: 'deposit_per_occurrence'; readonly authorize_auto_charge: boolean }
  | { readonly payment_mode: 'on_site' };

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

/** Cartão que o servidor cobra: válido e com a autorização recorrente mais recente (012, `findRecurringConsent`). */
export async function loadSeriesCard(): Promise<SeriesCard | null> {
  const r = await listSavedCards().catch(() => undefined);
  if (r?.status !== 200 || !Array.isArray(r.data?.cards)) return null;
  const [card] = r.data.cards
    .filter((c) => c.consent_recurring_at && !c.is_expired)
    .sort((a, b) => Date.parse(b.consent_recurring_at!) - Date.parse(a.consent_recurring_at!));
  return card ? { brand: card.brand, last4: card.last4 } : null;
}

/** Vezes já passadas, para o "4 de 10 sessões"; nulo quando a série não termina por quantidade. */
export function seriesProgress(series: Series, now = Date.now()): { readonly done: number; readonly times: number } | null {
  if (series.rule?.ends !== 'after_n' || !series.rule.after_n) return null;
  const done = series.occurrences.reduce((max, o) => (o.planned_start && Date.parse(o.planned_start) <= now ? Math.max(max, o.sequence ?? 0) : max), 0);
  return { done, times: series.rule.after_n };
}
