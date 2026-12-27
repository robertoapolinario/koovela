import { listCombos, listServices, type ServiceView } from './generated/catalog/client.ts';
import { listProfessionals, type ProfessionalSummary } from './generated/workforce/client.ts';

export type Names = Readonly<Record<string, string>>;

const PAGE = 100;

interface Page {
  readonly status: number;
  readonly data: unknown;
}

/** Percorre todas as páginas; se uma falhar, fica com o que já veio (falta só o nome, não a tela). */
async function everyPage<T>(fetchPage: (params: { limit: number; cursor?: string }) => Promise<Page>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null | undefined;
  do {
    const r = await fetchPage({ limit: PAGE, ...(cursor ? { cursor } : {}) }).catch(() => undefined);
    if (r?.status !== 200) break;
    const page = r.data as { readonly items?: readonly T[]; readonly next_cursor?: string | null };
    items.push(...(page.items ?? []));
    cursor = page.next_cursor;
  } while (cursor);
  return items;
}

/** Nome de cada serviço e combo do catálogo, por id. */
export async function loadItemNames(): Promise<Names> {
  const [services, combos] = await Promise.all([
    everyPage<{ service_id: string; name: string }>((p) => listServices(p)),
    everyPage<{ combo_id: string; name: string }>((p) => listCombos(p)),
  ]);
  return Object.fromEntries([...services.map((s) => [s.service_id, s.name]), ...combos.map((c) => [c.combo_id, c.name])]);
}

/** Serviços à venda do negócio, com o preço da versão em vigor. */
export const loadServices = (businessId: string): Promise<ServiceView[]> => everyPage<ServiceView>((p) => listServices({ ...p, business_id: businessId, state: 'active' }));

/** Quem está na equipe do negócio hoje. */
export const loadTeam = (businessId: string): Promise<ProfessionalSummary[]> => everyPage<ProfessionalSummary>((p) => listProfessionals({ ...p, business_id: businessId }));

/** Nome de cada pessoa da equipe, inclusive de quem já saiu, por id. */
export async function loadProfessionalNames(): Promise<Names> {
  const people = await everyPage<{ professional_id: string; display_name: string }>((p) => listProfessionals({ ...p, include_inactive: true }));
  return Object.fromEntries(people.map((p) => [p.professional_id, p.display_name]));
}
