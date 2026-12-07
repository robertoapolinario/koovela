import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { Kysely } from 'kysely';
import { loadKeys } from '@koovela/platform-config';
import { s3Store, type ObjectStore } from '@koovela/platform-media';
import type { WorkforceGlobalDb } from './db.ts';
import { workforceRoutes } from './http/routes.ts';
import { defaultPorts, type WorkforcePorts } from './ports.ts';
import { releaseFromSnapshot } from './release-flag.ts';
import { sharedSpaces, type WorkforceSpaces } from './tenant-db.ts';

export interface WorkforcePluginOptions {
  readonly db?: Kysely<WorkforceGlobalDb>;
  readonly spaces?: WorkforceSpaces | undefined;
  readonly ports?: Partial<WorkforcePorts> | undefined;
  readonly store?: ObjectStore | undefined;
  readonly cdnBaseUrl?: string | undefined;
  readonly maxBytes?: number | undefined;
  readonly gatewayToken?: string | undefined;
  readonly serviceToken?: string | undefined;
  readonly releaseOn?: ((ctx: { readonly tenantId?: string | undefined }) => boolean) | undefined;
  readonly now?: (() => Date) | undefined;
}

type Cfg = Record<string, string | number | boolean | undefined>;
let cfg: Cfg | undefined;
const config = (): Cfg =>
  (cfg ??= loadKeys([
    'GATEWAY_SERVICE_TOKEN',
    'IDENTITY_SERVICE_TOKEN',
    'TENANCY_SERVICE_TOKEN',
    'CATALOG_SERVICE_TOKEN',
    'WORKFORCE_SERVICE_TOKEN',
    'SCHEDULING_SERVICE_TOKEN',
    'CDN_BASE_URL',
    'MEDIA_MAX_BYTES',
    'MEDIA_S3_ENDPOINT',
    'MEDIA_BUCKET',
    'MEDIA_S3_KEY_ID',
    'MEDIA_S3_SECRET',
  ]) as Cfg);

export const workforcePlugin = fp(
  async (app: FastifyInstance, opts: WorkforcePluginOptions) => {
    const spaces = opts.spaces ?? sharedSpaces();
    const basePorts = defaultPorts({
      identityToken: () => config().IDENTITY_SERVICE_TOKEN as string | undefined,
      tenancyToken: () => config().TENANCY_SERVICE_TOKEN as string | undefined,
      catalogToken: () => config().CATALOG_SERVICE_TOKEN as string | undefined,
      schedulingToken: () => config().SCHEDULING_SERVICE_TOKEN as string | undefined,
      gatewayToken: () => opts.gatewayToken ?? (config().GATEWAY_SERVICE_TOKEN as string | undefined),
    });
    const ports: WorkforcePorts = {
      identity: opts.ports?.identity ?? basePorts.identity,
      tenancy: opts.ports?.tenancy ?? basePorts.tenancy,
      catalog: opts.ports?.catalog ?? basePorts.catalog,
      appointments: opts.ports?.appointments ?? basePorts.appointments,
      psp: opts.ports?.psp ?? basePorts.psp,
    };
    const store =
      opts.store ??
      s3Store({
        endpoint: config().MEDIA_S3_ENDPOINT as string | undefined,
        bucket: String(config().MEDIA_BUCKET),
        accessKeyId: config().MEDIA_S3_KEY_ID as string | undefined,
        secretAccessKey: config().MEDIA_S3_SECRET as string | undefined,
      });

    await app.register(workforceRoutes, {
      spaces,
      ports,
      store,
      cdnBaseUrl: opts.cdnBaseUrl ?? String(config().CDN_BASE_URL),
      maxBytes: opts.maxBytes ?? Number(config().MEDIA_MAX_BYTES),
      gatewayToken: () => opts.gatewayToken ?? (config().GATEWAY_SERVICE_TOKEN as string | undefined),
      serviceToken: () => opts.serviceToken ?? (config().WORKFORCE_SERVICE_TOKEN as string | undefined),
      releaseOn: opts.releaseOn ?? releaseFromSnapshot(),
      now: opts.now,
    });
  },
  { name: 'koovela-workforce', fastify: '5.x' },
);
