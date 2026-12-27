import { binToUuid } from '@koovela/platform-tenancy';
import type { BusinessView } from '../../clients/ports.ts';
import type { ProfessionalNamePort } from '../../clients/workforce.ts';
import type { HoldReason, ModerationKind, ReportReason } from '../../db.ts';
import type { Enabled } from '../../release-flag.ts';
import { listTenantIds, type EngagementSpaces } from '../../tenant-db.ts';
import { maskPersonalData } from '../screening/personal-data.ts';

export interface ModerationItem {
  readonly review_id: string;
  readonly kind: ModerationKind;
  readonly reason: HoldReason | ReportReason;
  /** O que o estabelecimento escreveu na denúncia. */
  readonly report_note: string | null;
  readonly due_at: string;
  readonly rating: number;
  readonly comment: string | null;
  readonly author_display: string;
  readonly service_month: string;
  readonly business_name: string | null;
  readonly branch_name: string | null;
  readonly professional_name: string | null;
}

export interface ModerationQueue {
  readonly counts: { readonly held: number; readonly reported: number };
  /** As de prazo mais curto, até 100; as seguintes entram conforme estas são decididas. */
  readonly items: readonly ModerationItem[];
}

export interface QueueDeps {
  readonly spaces: EngagementSpaces;
  readonly enabled: Enabled;
  readonly businesses: (tenantId: string) => Promise<readonly BusinessView[]>;
  readonly names: ProfessionalNamePort;
}

const PAGE = 100;

/** A Gestão só tem o que moderar se a função estiver ligada para algum tenant. */
export async function moderationAvailable(spaces: EngagementSpaces, enabled: Enabled): Promise<boolean> {
  return (await listTenantIds(spaces.global)).some(enabled);
}

export async function listModerationQueue(deps: QueueDeps, kind: ModerationKind | undefined): Promise<ModerationQueue> {
  const queue = (await deps.spaces.global.selectFrom('engagement_moderation_queue').selectAll().orderBy('due_at').orderBy('review_id').execute()).filter((q) => deps.enabled(binToUuid(q.tenant_id)));
  const counts = { held: queue.filter((q) => q.kind === 'held').length, reported: queue.filter((q) => q.kind === 'reported').length };
  const shown = queue.filter((q) => !kind || q.kind === kind).slice(0, PAGE);

  const byTenant = new Map<string, typeof shown>();
  for (const q of shown) byTenant.set(binToUuid(q.tenant_id), [...(byTenant.get(binToUuid(q.tenant_id)) ?? []), q]);
  const items = (await Promise.all([...byTenant].map(([tenantId, rows]) => ofTenant(deps, tenantId, rows)))).flat();
  return { counts, items: items.sort((a, b) => a.due_at.localeCompare(b.due_at)) };
}

async function ofTenant(deps: QueueDeps, tenantId: string, queued: readonly { readonly review_id: Buffer; readonly kind: ModerationKind; readonly due_at: Date }[]): Promise<ModerationItem[]> {
  const db = deps.spaces.tenant(tenantId);
  const ids = queued.map((q) => q.review_id);
  const [reviews, reports, businesses] = await Promise.all([
    db.selectFrom('engagement_review').selectAll().where('review_id', 'in', ids).where('state', '!=', 'removed').execute(),
    db.selectFrom('engagement_review_report').selectAll().where('review_id', 'in', ids).where('state', '=', 'open').execute(),
    // Sem os nomes ainda dá para decidir.
    deps.businesses(tenantId).catch(() => []),
  ]);
  const professionalIds = [...new Set(reviews.flatMap((r) => (r.professional_id ? [binToUuid(r.professional_id)] : [])))];
  const names = new Map(await Promise.all(professionalIds.map(async (id) => [id, await deps.names.professionalName(tenantId, id).catch(() => null)] as const)));

  return queued.flatMap((q): ModerationItem[] => {
    const r = reviews.find((x) => x.review_id.equals(q.review_id));
    const report = reports.find((x) => x.review_id.equals(q.review_id));
    const held = r?.state === 'held';
    const reason = held ? r.hold_reason : report?.reason;
    if (!r || !reason) return [];
    const business = businesses.find((b) => b.business_id === binToUuid(r.business_id));
    return [
      {
        review_id: binToUuid(r.review_id),
        kind: held ? 'held' : 'reported',
        reason,
        report_note: report?.note ? maskPersonalData(report.note) : null,
        due_at: q.due_at.toISOString(),
        rating: r.rating,
        comment: r.comment === null ? null : maskPersonalData(r.comment),
        author_display: r.author_display,
        service_month: r.service_month,
        business_name: business?.name ?? null,
        branch_name: business?.branches?.find((b) => b.branch_id === binToUuid(r.branch_id))?.name ?? null,
        professional_name: (r.professional_id && names.get(binToUuid(r.professional_id))) || null,
      },
    ];
  });
}
