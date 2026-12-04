import type { Kysely } from 'kysely';
import { newId, type Envelope, type Topology } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { CatalogTenantDb } from '../db.ts';
import { publishCatalogEvent } from '../events.ts';
import { sharedSpaces, type CatalogSpaces } from '../tenant-db.ts';
import { resolveVersionAt } from '../versions/versions.ts';

export const branchClonedTopology: Topology = {
  exchange: 'tenancy.events',
  queue: 'catalog.branch-cloned',
  bindings: ['tenancy.branch.cloned.v1'],
  dlq: 'catalog.branch-cloned.dlq',
};

/**
 * Copia disponibilidade (`catalog_service_branch`) e preços próprios vigentes/agendados da filial
 * de origem para a filial clonada (T022; REQ-CAT-011, SC-005). Idempotente por evento e por
 * `(source_branch_id, target_branch_id)`.
 */
export async function copyCatalogForClonedBranch(
  tenant: Kysely<CatalogTenantDb>,
  opts: { readonly tenantId: string; readonly sourceBranchId: string; readonly targetBranchId: string; readonly actorId?: string | undefined; readonly correlationId?: string | undefined; readonly now?: Date | undefined },
): Promise<number> {
  const srcBin = uuidToBin(opts.sourceBranchId);
  const dstBin = uuidToBin(opts.targetBranchId);
  const now = opts.now ?? new Date();
  let copied = 0;

  await tenant.transaction().execute(async (trx) => {
    // Se já existem linhas na filial destino, preserva idempotência por (source, target).
    const existingTarget = await trx.selectFrom('catalog_service_branch').select('service_id').where('branch_id', '=', dstBin).executeTakeFirst();
    if (existingTarget) return;

    const services = await trx.selectFrom('catalog_service').select(['service_id', 'business_id', 'all_branches']).where('state', '!=', 'archived').execute();
    const srcAvailRows = await trx.selectFrom('catalog_service_branch').selectAll().where('branch_id', '=', srcBin).execute();
    const srcAvailMap = new Map(srcAvailRows.map((r) => [binToUuid(r.service_id), Boolean(r.available)]));

    for (const svc of services) {
      const sid = binToUuid(svc.service_id);
      const available = srcAvailMap.has(sid) ? srcAvailMap.get(sid)! : Boolean(svc.all_branches);
      await trx
        .insertInto('catalog_service_branch')
        .values({ service_id: svc.service_id, branch_id: dstBin, available, updated_at: now })
        .onDuplicateKeyUpdate({ available, updated_at: now })
        .execute();

      const priceRows = await trx
        .selectFrom('catalog_branch_price_version')
        .selectAll()
        .where('service_id', '=', svc.service_id)
        .where('branch_id', '=', srcBin)
        .execute();
      const activePrice = resolveVersionAt(
        priceRows.map((r) => ({ id: binToUuid(r.version_id), number: Number(r.number), valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at), row: r })),
        now,
      )?.row;
      let newPriceVersionId: string | null = null;
      if (activePrice && activePrice.amount_cents !== null) {
        newPriceVersionId = newId();
        await trx
          .insertInto('catalog_branch_price_version')
          .values({
            version_id: uuidToBin(newPriceVersionId),
            service_id: svc.service_id,
            branch_id: dstBin,
            number: 1,
            amount_cents: activePrice.amount_cents,
            currency: activePrice.currency,
            valid_from: now,
            status: 'current',
            author_id: activePrice.author_id,
            created_at: now,
          })
          .execute();
      }
      await publishCatalogEvent(
        trx,
        'catalog.branch_availability.changed.v1',
        {
          service_id: sid,
          branch_id: opts.targetBranchId,
          business_id: binToUuid(svc.business_id),
          available,
          branch_price_version_id: newPriceVersionId,
          valid_from: now.toISOString(),
        },
        {
          tenantId: opts.tenantId,
          actorType: 'system',
          actorId: opts.actorId ?? 'catalog:branch-cloned',
          correlationId: opts.correlationId ?? newId(),
        },
      );
      copied += 1;
    }
  });

  return copied;
}

export function branchClonedConsumer(spaces: () => CatalogSpaces = sharedSpaces) {
  return {
    topology: branchClonedTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      const d = env.data as { source_branch_id?: string; target_branch_id?: string };
      if (!d.source_branch_id || !d.target_branch_id) return 'ignored';
      const tenant = spaces().tenant(env.tenant_id);
      const inserted = await tenant
        .insertInto('catalog_inbox')
        .ignore()
        .values({ consumer: branchClonedTopology.queue, event_id: uuidToBin(env.event_id) })
        .executeTakeFirst();
      if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) === 0) return 'duplicate';
      const n = await copyCatalogForClonedBranch(tenant, {
        tenantId: env.tenant_id,
        sourceBranchId: d.source_branch_id,
        targetBranchId: d.target_branch_id,
        correlationId: env.correlation_id,
      });
      return n > 0 ? 'cloned' : 'empty';
    },
  };
}
