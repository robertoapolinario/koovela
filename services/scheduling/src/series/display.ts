import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { AppointmentRow } from '../appointments/transition.ts';
import { resolveDisplayMeta, type MoneyJson } from '../appointments/view.ts';
import type { MaterializerDeps } from './materializer.ts';
import type { SeriesView } from './view.ts';

/** O que a tela mostra de cada série (T048; REQ-SER-050): nomes e o sinal que cada vez cobraria. */
export interface SeriesDisplayView {
  readonly business_name: string;
  readonly business_slug: string;
  readonly service_name: string;
  readonly professional_name: string;
  /** Sinal de uma vez pela política vigente e pelo preço da vez mais recente; nulo sem sinal ou com preço oculto. */
  readonly deposit: MoneyJson | null;
}

export type SeriesListItem = SeriesView & { readonly display?: SeriesDisplayView | null };

/** Completa a lista "Minhas séries" (C14/W16) a partir do agendamento mais recente de cada série. */
export async function withDisplay(
  deps: Pick<MaterializerDeps, 'tenant' | 'projections' | 'ports' | 'now'>,
  tenantId: string,
  views: readonly SeriesView[],
): Promise<SeriesListItem[]> {
  const latest = new Map(
    views.flatMap((v) => {
      const id = v.occurrences.findLast((o) => o.appointment_id)?.appointment_id;
      return id ? [[v.series_id, id] as const] : [];
    }),
  );
  if (latest.size === 0) return views.map((v) => ({ ...v, display: null }));
  const rows = (await deps.tenant
    .selectFrom('scheduling_appointment')
    .selectAll()
    .where('appointment_id', 'in', [...latest.values()].map(uuidToBin))
    .execute()) as AppointmentRow[];

  // Uma consulta de negócios por lista, e não uma por série.
  const summaries = deps.ports.tenancy.getBusinessesSummary({ tenantId }).catch(() => []);
  const ports = { ...deps.ports, tenancy: { ...deps.ports.tenancy, getBusinessesSummary: () => summaries } };

  return Promise.all(
    views.map(async (v) => {
      const id = latest.get(v.series_id);
      const row = id ? rows.find((r) => r.appointment_id.equals(uuidToBin(id))) : undefined;
      if (!row) return { ...v, display: null };
      const meta = await resolveDisplayMeta({ ports, projections: deps.projections }, { tenantId, row });
      return {
        ...v,
        display: {
          business_name: meta.businessName,
          business_slug: meta.businessSlug,
          service_name: meta.serviceName,
          professional_name: meta.professionalDisplayName,
          deposit: meta.priceDisplay === 'never' ? null : await depositOf(deps, tenantId, v, row),
        },
      };
    }),
  );
}

async function depositOf(deps: Pick<MaterializerDeps, 'ports' | 'now'>, tenantId: string, v: SeriesView, row: AppointmentRow): Promise<MoneyJson | null> {
  const policy = await deps.ports.policy
    ?.getActivePolicyVersion?.({
      tenantId,
      businessId: binToUuid(row.business_id),
      branchId: v.branch_id,
      itemKind: row.item_kind,
      itemId: v.item_id,
      at: deps.now?.() ?? new Date(),
      consumerId: v.consumer_id,
      priceCents: BigInt(row.price_snapshot_cents ?? 0),
    })
    .catch(() => null);
  const cents = policy?.deposit_cents;
  return cents ? { amount_cents: Number(cents), currency: 'BRL' } : null;
}
