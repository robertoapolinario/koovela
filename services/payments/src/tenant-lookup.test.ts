import { schemaNameFor } from '@koovela/platform-tenancy';
import { describe, expect, it, vi } from 'vitest';
import type { CatalogPackagePort } from './clients/catalog.ts';
import type { SchedulingPort } from './clients/scheduling.ts';
import {
  resolveTenantByAppointmentId,
  resolveTenantByPackageId,
  resolveTenantByPaymentRequestId,
} from './tenant-lookup.ts';

const TENANT_A = '01900000-0000-7000-8000-00000000000a';
const TENANT_B = '01900000-0000-7000-8000-00000000000b';
const CONSUMER_A = '01900000-0000-7000-8000-00000000001a';
const CONSUMER_B = '01900000-0000-7000-8000-00000000001b';

function makeSchemaLookupDb(tenantIds: readonly string[]) {
  const rows = tenantIds.map((id) => ({ schema_name: schemaNameFor(id) }));
  return {
    getExecutor: () => ({
      executeQuery: async () => ({ rows }),
      transformQuery: (node: unknown) => node,
      compileQuery: (node: unknown) => ({ sql: '', parameters: [], query: node }),
      adapter: { supportsReturning: false },
      plugins: [],
      withPluginAtFront: function () {
        return this;
      },
      withPlugins: function () {
        return this;
      },
      withPlugin: function () {
        return this;
      },
    }),
  } as never;
}

describe('tenant-lookup (T091)', () => {
  it('resolveTenantByPaymentRequestId: encontra o tenant do dono e nega outro consumidor', async () => {
    const schemaDb = makeSchemaLookupDb([TENANT_A, TENANT_B]);
    const tenantDbFor = (tid: string) =>
      ({
        selectFrom: () => ({
          select: () => ({
            where: (_col: string, _op: string, val: string) => ({
              limit: () => ({
                executeTakeFirst: async () =>
                  tid === TENANT_B && val === 'req_1' ? { id: 'req_1', consumer_id: CONSUMER_B } : undefined,
              }),
            }),
          }),
        }),
      }) as never;

    expect(await resolveTenantByPaymentRequestId(schemaDb, tenantDbFor, CONSUMER_B, 'req_1')).toBe(TENANT_B);
    expect(await resolveTenantByPaymentRequestId(schemaDb, tenantDbFor, CONSUMER_A, 'req_1')).toBeUndefined();
    expect(await resolveTenantByPaymentRequestId(schemaDb, tenantDbFor, CONSUMER_B, 'req_missing')).toBeUndefined();
  });

  it('resolveTenantByPaymentRequestId: permite pedido sem consumer_id vinculado', async () => {
    const schemaDb = makeSchemaLookupDb([TENANT_A]);
    const tenantDbFor = () =>
      ({
        selectFrom: () => ({
          select: () => ({
            where: () => ({
              limit: () => ({
                executeTakeFirst: async () => ({ id: 'req_open', consumer_id: null }),
              }),
            }),
          }),
        }),
      }) as never;

    expect(await resolveTenantByPaymentRequestId(schemaDb, tenantDbFor, CONSUMER_A, 'req_open')).toBe(TENANT_A);
  });

  it('resolveTenantByAppointmentId: encontra o tenant do dono e nega outro consumidor', async () => {
    const schemaDb = makeSchemaLookupDb([TENANT_A, TENANT_B]);
    const scheduling: SchedulingPort = {
      getPaymentContext: vi.fn(async (tid, apptId) =>
        tid === TENANT_B && apptId === 'appt_1'
          ? {
              appointment_id: 'appt_1',
              business_id: 'biz_1',
              branch_id: 'br_1',
              consumer_id: CONSUMER_B,
              state: 'PENDENTE_PAGAMENTO',
              amount_cents: 5000n,
              amount_due_cents: 5000n,
              charge_kind: 'deposit' as const,
              currency: 'BRL',
              hold_expires_at: null,
            }
          : null,
      ),
    };

    expect(await resolveTenantByAppointmentId(schemaDb, scheduling, CONSUMER_B, 'appt_1')).toBe(TENANT_B);
    expect(await resolveTenantByAppointmentId(schemaDb, scheduling, CONSUMER_A, 'appt_1')).toBeUndefined();
  });

  it('resolveTenantByPackageId: resolve o tenant que possui o pacote', async () => {
    const schemaDb = makeSchemaLookupDb([TENANT_A, TENANT_B]);
    const catalog: CatalogPackagePort = {
      getPackageForPurchase: vi.fn(async (tid, pkgId) =>
        tid === TENANT_B && pkgId === 'pkg_1'
          ? {
              package_id: 'pkg_1',
              package_version_id: 'ver_1',
              business_id: 'biz_1',
              name: 'Pacote',
              sessions: 5,
              price_cents: 10000n,
              scope_branch_id: null,
              validity_days: 60,
              active: true,
            }
          : null,
      ),
    };

    expect(await resolveTenantByPackageId(schemaDb, catalog, 'pkg_1')).toBe(TENANT_B);
    expect(await resolveTenantByPackageId(schemaDb, catalog, 'pkg_missing')).toBeUndefined();
  });
});
