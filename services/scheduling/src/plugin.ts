import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { Redis } from 'ioredis';
import type { Kysely } from 'kysely';
import { loadKeys } from '@koovela/platform-config';
import { offerUnsubscribeSecret } from '@koovela/platform-crypto';
import { redisFreeTimeCache, type FreeTimeCache } from './cache/free-time-cache.ts';
import { defaultPorts, type SchedulingPorts } from './clients/index.ts';
import { noteCryptoFromConfig, type NoteCrypto } from './crypto.ts';
import type { SchedulingGlobalDb } from './db.ts';
import { consumerAppointmentRoutes } from './http/consumer.ts';
import { registerIdleRoutes } from './http/idle.ts';
import { registerOfferRoutes } from './http/offers.ts';
import { registerOfferOptinRoutes } from './http/optins.ts';
import { problemHandler } from './http/problem.ts';
import { proAppointmentRoutes } from './http/pro.ts';
import { schedulingRoutes } from './http/routes.ts';
import { registerSeriesRoutes } from './http/series.ts';
import { staffAppointmentRoutes } from './http/staff-appointments.ts';
import { registerWaitlistStaffRoutes } from './http/waitlist-staff.ts';
import { registerWaitlistRoutes } from './http/waitlist.ts';
import { sharedRedis } from './redis.ts';
import { localPolicyPort } from './policy/port.ts';
import {
  flagsLoaded,
  releaseAppointmentsFromSnapshot,
  releaseFromSnapshot,
  releaseIdleFromSnapshot,
  releasePaymentsFromSnapshot,
  releasePolicyFromSnapshot,
  releaseSeriesFromSnapshot,
  releaseWaitlistFromSnapshot,
} from './release-flag.ts';
import { sharedSpaces, type SchedulingSpaces } from './tenant-db.ts';

export interface SchedulingPluginOptions {
  readonly db?: Kysely<SchedulingGlobalDb> | undefined;
  readonly spaces?: SchedulingSpaces | undefined;
  readonly ports?: Partial<SchedulingPorts> | undefined;
  readonly redis?: (() => Promise<Redis | null>) | undefined;
  readonly cache?: FreeTimeCache | undefined;
  readonly crypto?: NoteCrypto | undefined;
  readonly gatewayToken?: string | undefined;
  readonly serviceToken?: string | undefined;
  readonly releaseOn?: ((ctx: { readonly tenantId?: string | undefined }) => boolean) | undefined;
  readonly releaseAppointmentsOn?: ((ctx: { readonly tenantId?: string | undefined }) => boolean) | undefined;
  /** Liberação das séries (spec 013, flag `scheduling.series`). */
  readonly releaseSeriesOn?: ((ctx: { readonly tenantId?: string | undefined }) => boolean) | undefined;
  /** Liberação da fila de espera (spec 014, flag `scheduling.waitlist`). */
  readonly releaseWaitlistOn?: ((ctx: { readonly tenantId?: string | undefined }) => boolean) | undefined;
  /** Liberação do horário ocioso e das ofertas (spec 014, flag `scheduling.idle`). */
  readonly releaseIdleOn?: ((ctx: { readonly tenantId?: string | undefined }) => boolean) | undefined;
  readonly offerUnsubscribeSecret?: string | undefined;
  readonly now?: (() => Date) | undefined;
  readonly failAfterStepIndex?: number | undefined;
}

type Cfg = Record<string, string | number | boolean | undefined>;
let cfg: Cfg | undefined;
const config = (): Cfg =>
  (cfg ??= loadKeys([
    'CORE_URL',
    'GATEWAY_SERVICE_TOKEN',
    'TENANCY_SERVICE_TOKEN',
    'CATALOG_SERVICE_TOKEN',
    'WORKFORCE_SERVICE_TOKEN',
    'IDENTITY_SERVICE_TOKEN',
    'SCHEDULING_SERVICE_TOKEN',
    'PAYMENTS_SERVICE_TOKEN',
    'HMAC_KEY_EMAIL',
  ]) as Cfg);

/** Sem a chave, todo link de descadastro é recusado (falha fechada). */
const unsubscribeSecretFromConfig = (): string | undefined => {
  const key = config().HMAC_KEY_EMAIL;
  return typeof key === 'string' && key ? offerUnsubscribeSecret(key) : undefined;
};

type FlagCheck = (ctx: { readonly tenantId?: string | undefined }) => boolean;

/** Portas HTTP padrão do domínio, também usadas pelos jobs e consumidores do `workers` (ex.: séries, T008). */
export function productionPorts(gatewayTokenOverride?: string): SchedulingPorts {
  const gatewayToken = () => gatewayTokenOverride ?? (config().GATEWAY_SERVICE_TOKEN as string | undefined);
  return defaultPorts({
    coreBaseUrl: String(config().CORE_URL ?? 'http://127.0.0.1:8080'),
    gatewayToken,
    tenancyToken: () => config().TENANCY_SERVICE_TOKEN as string | undefined,
    catalogToken: () => config().CATALOG_SERVICE_TOKEN as string | undefined,
    workforceToken: () => config().WORKFORCE_SERVICE_TOKEN as string | undefined,
    identityToken: () => config().IDENTITY_SERVICE_TOKEN as string | undefined,
    paymentsToken: () => config().PAYMENTS_SERVICE_TOKEN as string | undefined,
  });
}

/**
 * Portas dos jobs e consumidores no `workers`: as de produção mais a política local (010). Sem a política, a
 * vez da série criada pelo `workers` congelaria `policy_version_id` nulo, e a comparação com a vez criada
 * pela API geraria um aviso falso de mudança de política (spec 013, T046; REQ-SER-011/013).
 */
export function workerPorts(
  spaces: () => SchedulingSpaces = sharedSpaces,
  flags: { readonly policyOn: FlagCheck; readonly paymentsOn: FlagCheck; readonly loaded: () => Promise<void> } = {
    policyOn: releasePolicyFromSnapshot(),
    paymentsOn: releasePaymentsFromSnapshot(),
    loaded: flagsLoaded,
  },
): SchedulingPorts {
  const base = productionPorts();
  const local = localPolicyPort({ spaces, tenancy: () => base.tenancy, policyOn: flags.policyOn, paymentsOn: flags.paymentsOn });
  return {
    ...base,
    policy: {
      async getActivePolicyVersion(input) {
        await flags.loaded();
        return local.getActivePolicyVersion!(input);
      },
    },
  };
}

export const schedulingPlugin = fp(
  async (app: FastifyInstance, opts: SchedulingPluginOptions) => {
    const spaces = opts.spaces ?? sharedSpaces();
    const getRedis = opts.redis ?? (() => sharedRedis().catch(() => null));
    const cache = opts.cache ?? redisFreeTimeCache(getRedis);
    const gatewayToken = () => opts.gatewayToken ?? (config().GATEWAY_SERVICE_TOKEN as string | undefined);
    const basePorts = productionPorts(opts.gatewayToken);
    const tenancyPort = opts.ports?.tenancy ?? basePorts.tenancy;
    const ports: SchedulingPorts = {
      tenancy: tenancyPort,
      catalog: opts.ports?.catalog ?? basePorts.catalog,
      workforce: opts.ports?.workforce ?? basePorts.workforce,
      subjectDuration: opts.ports?.subjectDuration ?? basePorts.subjectDuration,
      identity: opts.ports?.identity ?? basePorts.identity,
      policy: opts.ports?.policy ?? localPolicyPort({ spaces: () => spaces, tenancy: () => tenancyPort, policyOn: releasePolicyFromSnapshot(), paymentsOn: releasePaymentsFromSnapshot() }),
      loyalty: opts.ports?.loyalty,
      campaign: opts.ports?.campaign,
      giftCard: opts.ports?.giftCard,
      payments: opts.ports?.payments ?? basePorts.payments,
    };

    let cachedCrypto = opts.crypto;
    const getNoteCrypto = (): NoteCrypto => (cachedCrypto ??= noteCryptoFromConfig());
    const releaseAppointmentsOn = opts.releaseAppointmentsOn ?? releaseAppointmentsFromSnapshot();

    await app.register(schedulingRoutes, {
      spaces,
      ports,
      getRedis,
      cache,
      gatewayToken,
      serviceToken: () => opts.serviceToken ?? (config().SCHEDULING_SERVICE_TOKEN as string | undefined),
      releaseOn: opts.releaseOn ?? releaseFromSnapshot(),
      now: opts.now,
      failAfterStepIndex: opts.failAfterStepIndex,
    });

    await app.register(async (sub) => {
      problemHandler(sub);
      consumerAppointmentRoutes(sub, {
        spaces,
        ports,
        getRedis,
        getNoteCrypto,
        cache,
        gatewayToken,
        releaseAppointmentsOn,
        now: opts.now,
      });
      staffAppointmentRoutes(sub, {
        spaces,
        ports,
        getRedis,
        getNoteCrypto,
        cache,
        gatewayToken,
        releaseAppointmentsOn,
        now: opts.now,
      });
      proAppointmentRoutes(sub, {
        spaces,
        ports,
        getNoteCrypto,
        gatewayToken,
        releaseAppointmentsOn,
        now: opts.now,
      });
      registerSeriesRoutes(sub, {
        spaces,
        ports,
        getRedis,
        cache,
        gatewayToken,
        releaseSeriesOn: opts.releaseSeriesOn ?? releaseSeriesFromSnapshot(),
        now: opts.now,
      });
      const waitlist = { spaces, ports, getRedis, gatewayToken, releaseWaitlistOn: opts.releaseWaitlistOn ?? releaseWaitlistFromSnapshot(), now: opts.now };
      const releaseIdleOn = opts.releaseIdleOn ?? releaseIdleFromSnapshot();
      registerWaitlistRoutes(sub, { ...waitlist, releaseIdleOn });
      registerOfferRoutes(sub, { ...waitlist, releaseIdleOn, cache });
      registerIdleRoutes(sub, { spaces, ports, gatewayToken, releaseIdleOn, now: opts.now });
      registerWaitlistStaffRoutes(sub, { ...waitlist, getNoteCrypto, cache });
      registerOfferOptinRoutes(sub, {
        spaces,
        ports,
        gatewayToken,
        releaseIdleOn,
        unsubscribeSecret: () => opts.offerUnsubscribeSecret ?? unsubscribeSecretFromConfig(),
        now: opts.now,
      });
    });
  },
  { name: 'koovela-scheduling', fastify: '5.x' },
);
