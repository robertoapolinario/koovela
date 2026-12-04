import type { Kysely } from 'kysely';
import { newId } from '@koovela/platform-outbox';
import type { DomainJob } from '@koovela/platform-runtime';
import { binToUuid } from '@koovela/platform-tenancy';
import type { CatalogTenantDb } from '../db.ts';
import { listTenantIdsFromSchemata, publishCatalogEvent, type CatalogEventType } from '../events.ts';
import { recordActivatedVersion } from '../metrics.ts';
import { sharedSpaces, type CatalogSpaces } from '../tenant-db.ts';
import { activateDueVersions, type VersionRecord } from './versions.ts';

/**
 * Job periódico do `workers` (T009; REQ-CAT-020, SC-003): ativa a cada minuto as versões agendadas
 * cuja vigência (`valid_from`) chegou, de forma idempotente, emitindo os eventos `.v1` pelo outbox.
 */
export async function activateScheduledVersionsForTenant(
  tenantDb: Kysely<CatalogTenantDb>,
  tenantId: string,
  now: Date = new Date(),
): Promise<number> {
  let activated = 0;

  // 1. Serviços
  const dueServices = await tenantDb
    .selectFrom('catalog_service_version')
    .select('service_id')
    .distinct()
    .where('status', '=', 'scheduled')
    .where('valid_from', '<=', now)
    .execute();
  for (const { service_id } of dueServices) {
    activated += await activateServiceVersions(tenantDb, tenantId, service_id, now);
  }

  // 2. Preços próprios por filial
  const dueBranchPrices = await tenantDb
    .selectFrom('catalog_branch_price_version')
    .select(['service_id', 'branch_id'])
    .distinct()
    .where('status', '=', 'scheduled')
    .where('valid_from', '<=', now)
    .execute();
  for (const { service_id, branch_id } of dueBranchPrices) {
    activated += await activateBranchPriceVersions(tenantDb, tenantId, service_id, branch_id, now);
  }

  // 3. Combos
  const dueCombos = await tenantDb
    .selectFrom('catalog_combo_version')
    .select('combo_id')
    .distinct()
    .where('status', '=', 'scheduled')
    .where('valid_from', '<=', now)
    .execute();
  for (const { combo_id } of dueCombos) {
    activated += await activateComboVersions(tenantDb, tenantId, combo_id, now);
  }

  // 4. Pacotes
  const duePackages = await tenantDb
    .selectFrom('catalog_package_version')
    .select('package_id')
    .distinct()
    .where('status', '=', 'scheduled')
    .where('valid_from', '<=', now)
    .execute();
  for (const { package_id } of duePackages) {
    activated += await activatePackageVersions(tenantDb, tenantId, package_id, now);
  }

  return activated;
}

async function emitActivated(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  trx: any,
  tenantId: string,
  eventType: CatalogEventType,
  data: Record<string, unknown>,
): Promise<void> {
  await publishCatalogEvent(trx, eventType, data, {
    tenantId,
    actorType: 'system',
    actorId: 'catalog:activate-job',
    correlationId: newId(),
  });
}

async function activateServiceVersions(tenantDb: Kysely<CatalogTenantDb>, tenantId: string, serviceIdBin: Buffer, now: Date): Promise<number> {
  return tenantDb.transaction().execute(async (trx) => {
    const svc = await trx.selectFrom('catalog_service').select(['business_id', 'state']).where('service_id', '=', serviceIdBin).executeTakeFirst();
    if (!svc) return 0;
    const rows = await trx.selectFrom('catalog_service_version').selectAll().where('service_id', '=', serviceIdBin).execute();
    const mapped: VersionRecord[] = rows.map((r) => ({ id: binToUuid(r.service_version_id), number: r.number, valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at) }));
    const updates = activateDueVersions(mapped, now);
    if (updates.length === 0) return 0;
    for (const u of updates) {
      const targetRow = rows.find((r) => binToUuid(r.service_version_id) === u.id)!;
      await trx.updateTable('catalog_service_version').set({ status: u.status }).where('service_version_id', '=', targetRow.service_version_id).execute();
    }
    const winner = updates.find((u) => u.status === 'current')!;
    const winnerRow = rows.find((r) => binToUuid(r.service_version_id) === winner.id)!;
    await emitActivated(trx, tenantId, 'catalog.service.version_published.v1', {
      item_kind: 'service',
      item_id: binToUuid(serviceIdBin),
      business_id: binToUuid(svc.business_id),
      version_id: winner.id,
      valid_from: new Date(winnerRow.valid_from).toISOString(),
      state: svc.state,
    });
    recordActivatedVersion('service');
    return 1;
  });
}

async function activateBranchPriceVersions(
  tenantDb: Kysely<CatalogTenantDb>,
  tenantId: string,
  serviceIdBin: Buffer,
  branchIdBin: Buffer,
  now: Date,
): Promise<number> {
  return tenantDb.transaction().execute(async (trx) => {
    const svc = await trx.selectFrom('catalog_service').select('business_id').where('service_id', '=', serviceIdBin).executeTakeFirst();
    if (!svc) return 0;
    const sb = await trx.selectFrom('catalog_service_branch').select('available').where('service_id', '=', serviceIdBin).where('branch_id', '=', branchIdBin).executeTakeFirst();
    const rows = await trx.selectFrom('catalog_branch_price_version').selectAll().where('service_id', '=', serviceIdBin).where('branch_id', '=', branchIdBin).execute();
    const mapped: VersionRecord[] = rows.map((r) => ({ id: binToUuid(r.version_id), number: r.number, valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at) }));
    const updates = activateDueVersions(mapped, now);
    if (updates.length === 0) return 0;
    for (const u of updates) {
      const targetRow = rows.find((r) => binToUuid(r.version_id) === u.id)!;
      await trx.updateTable('catalog_branch_price_version').set({ status: u.status }).where('version_id', '=', targetRow.version_id).execute();
    }
    const winner = updates.find((u) => u.status === 'current')!;
    const winnerRow = rows.find((r) => binToUuid(r.version_id) === winner.id)!;
    await emitActivated(trx, tenantId, 'catalog.branch_availability.changed.v1', {
      service_id: binToUuid(serviceIdBin),
      branch_id: binToUuid(branchIdBin),
      business_id: binToUuid(svc.business_id),
      available: sb ? Boolean(sb.available) : true,
      branch_price_version_id: winnerRow.amount_cents === null ? null : winner.id,
      valid_from: new Date(winnerRow.valid_from).toISOString(),
    });
    recordActivatedVersion('branch_price');
    return 1;
  });
}

async function activateComboVersions(tenantDb: Kysely<CatalogTenantDb>, tenantId: string, comboIdBin: Buffer, now: Date): Promise<number> {
  return tenantDb.transaction().execute(async (trx) => {
    const combo = await trx.selectFrom('catalog_combo').select(['business_id', 'state']).where('combo_id', '=', comboIdBin).executeTakeFirst();
    if (!combo) return 0;
    const rows = await trx.selectFrom('catalog_combo_version').selectAll().where('combo_id', '=', comboIdBin).execute();
    const mapped: VersionRecord[] = rows.map((r) => ({ id: binToUuid(r.combo_version_id), number: r.number, valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at) }));
    const updates = activateDueVersions(mapped, now);
    if (updates.length === 0) return 0;
    for (const u of updates) {
      const targetRow = rows.find((r) => binToUuid(r.combo_version_id) === u.id)!;
      await trx.updateTable('catalog_combo_version').set({ status: u.status }).where('combo_version_id', '=', targetRow.combo_version_id).execute();
    }
    const winner = updates.find((u) => u.status === 'current')!;
    const winnerRow = rows.find((r) => binToUuid(r.combo_version_id) === winner.id)!;
    await emitActivated(trx, tenantId, 'catalog.combo.changed.v1', {
      item_kind: 'combo',
      item_id: binToUuid(comboIdBin),
      business_id: binToUuid(combo.business_id),
      version_id: winner.id,
      valid_from: new Date(winnerRow.valid_from).toISOString(),
      state: combo.state,
    });
    recordActivatedVersion('combo');
    return 1;
  });
}

async function activatePackageVersions(tenantDb: Kysely<CatalogTenantDb>, tenantId: string, packageIdBin: Buffer, now: Date): Promise<number> {
  return tenantDb.transaction().execute(async (trx) => {
    const pkg = await trx.selectFrom('catalog_package').select(['business_id', 'state']).where('package_id', '=', packageIdBin).executeTakeFirst();
    if (!pkg) return 0;
    const rows = await trx.selectFrom('catalog_package_version').selectAll().where('package_id', '=', packageIdBin).execute();
    const mapped: VersionRecord[] = rows.map((r) => ({ id: binToUuid(r.package_version_id), number: r.number, valid_from: new Date(r.valid_from), status: r.status, created_at: new Date(r.created_at) }));
    const updates = activateDueVersions(mapped, now);
    if (updates.length === 0) return 0;
    for (const u of updates) {
      const targetRow = rows.find((r) => binToUuid(r.package_version_id) === u.id)!;
      await trx.updateTable('catalog_package_version').set({ status: u.status }).where('package_version_id', '=', targetRow.package_version_id).execute();
    }
    const winner = updates.find((u) => u.status === 'current')!;
    const winnerRow = rows.find((r) => binToUuid(r.package_version_id) === winner.id)!;
    await emitActivated(trx, tenantId, 'catalog.package.changed.v1', {
      item_kind: 'package',
      item_id: binToUuid(packageIdBin),
      business_id: binToUuid(pkg.business_id),
      version_id: winner.id,
      valid_from: new Date(winnerRow.valid_from).toISOString(),
      state: pkg.state,
    });
    recordActivatedVersion('package');
    return 1;
  });
}

export async function runActivateScheduledVersions(spaces: CatalogSpaces = sharedSpaces(), now: Date = new Date()): Promise<number> {
  let total = 0;
  let offset = 0;
  const page = 100;
  for (;;) {
    const tenantIds = await listTenantIdsFromSchemata(page, offset, spaces);
    for (const tid of tenantIds) {
      total += await activateScheduledVersionsForTenant(spaces.tenant(tid), tid, now).catch((e: { code?: string }) => {
        if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return 0;
        throw e;
      });
    }
    if (tenantIds.length < page) break;
    offset += page;
  }
  return total;
}

export const catalogJobs: readonly DomainJob[] = [
  {
    name: 'activate_scheduled_versions',
    everyMs: 60_000,
    run: async () => runActivateScheduledVersions(),
  },
];
