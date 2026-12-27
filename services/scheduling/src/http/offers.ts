import { AppError } from '@koovela/platform-errors';
import { trustedActor } from '@koovela/platform-tenancy';
import { currentContext } from '@koovela/platform-tenant-context';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppointmentView } from '../appointments/view.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import { acceptOffer, dismissOffer, getOffer, type OfferDeps, type OfferView } from '../offers/accept.ts';
import { offerOptinTenantsOf } from '../idle/optin.ts';
import { waitlistTenantsOf } from '../waitlist/entry.ts';
import { createIdempotencyStore } from './idempotency.ts';
import { parseWith } from './problem.ts';
import { offerTenantsOf, type WaitlistRoutesOptions } from './waitlist.ts';

const uuid = z.uuid();
const idemHeader = z.string().min(1).max(128);

/** `AcceptOfferInput` do contrato waitlist-idle.openapi.yaml. Sem horário, vale o da oferta do endereço. */
const acceptBody = z.strictObject({
  start_at: z.iso.datetime({ offset: true }).optional(),
  channel: z.enum(['consumer_app', 'consumer_web']).default('consumer_web'),
});

/** Operações usadas pelas rotas; injetáveis para o teste de contrato. */
export interface OfferOps {
  tenantsOf(consumerId: string): Promise<readonly string[]>;
  idleTenantsOf?(consumerId: string): Promise<readonly string[]>;
  get(input: Parameters<typeof getOffer>[1]): Promise<OfferView>;
  accept(input: Parameters<typeof acceptOffer>[1]): Promise<AppointmentView>;
  dismiss(input: Parameters<typeof dismissOffer>[1]): Promise<void>;
}

export interface OfferRoutesOptions extends Omit<WaitlistRoutesOptions, 'ops'> {
  readonly cache?: FreeTimeCache | undefined;
  readonly ops?: OfferOps | undefined;
}

function defaultOps(opts: OfferRoutesOptions): OfferOps {
  const deps = (tenantId: string): OfferDeps => ({
    tenant: opts.spaces.tenant(tenantId),
    projections: opts.spaces.projections,
    ports: opts.ports,
    getRedis: opts.getRedis,
    cache: opts.cache,
    now: opts.now,
  });
  return {
    tenantsOf: (consumerId) => waitlistTenantsOf(opts.spaces.platform, consumerId),
    idleTenantsOf: (consumerId) => offerOptinTenantsOf(opts.spaces.platform, consumerId),
    get: (input) => getOffer(deps(input.tenantId), input),
    accept: (input) => acceptOffer(deps(input.tenantId), input),
    dismiss: (input) => dismissOffer(deps(input.tenantId), input),
  };
}

/** Rotas da vaga ofertada (spec 014, T019). */
export function registerOfferRoutes(app: FastifyInstance, opts: OfferRoutesOptions): void {
  const ops = opts.ops ?? defaultOps(opts);
  const idempotency = createIdempotencyStore(opts.getRedis);
  const correlation = (req: FastifyRequest) => currentContext()?.correlation_id ?? req.id;

  const requireConsumer = (req: FastifyRequest): string => {
    const actor = trustedActor(req.headers, opts.gatewayToken());
    if (!actor || actor.kind !== 'consumer') throw new AppError('platform.unauthorized', 401);
    return actor.subject_id;
  };

  /** A oferta não diz o tenant: procura nos poucos em que a pessoa está na fila ou aceita ofertas. */
  const onOffer = async <T>(req: FastifyRequest, params: { offer_id: string }, run: (who: { tenantId: string; consumerId: string; offerId: string }) => Promise<T>): Promise<T> => {
    const consumerId = requireConsumer(req);
    const offerId = parseWith(uuid, params.offer_id, '/params/offer_id');
    for (const tenantId of await offerTenantsOf(ops, opts, consumerId)) {
      try {
        return await run({ tenantId, consumerId, offerId });
      } catch (err) {
        if (!(err instanceof AppError && err.code === 'offer.not_found')) throw err;
      }
    }
    throw new AppError('offer.not_found', 404);
  };

  app.get<{ Params: { offer_id: string } }>('/v1/consumer/offers/:offer_id', (req) => onOffer(req, req.params, (who) => ops.get(who)));

  app.post<{ Params: { offer_id: string } }>('/v1/consumer/offers/:offer_id/accept', async (req, reply) => {
    const key = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(acceptBody, req.body ?? {}, '/body');
    const out = await onOffer(req, req.params, (who) =>
      idempotency.withIdempotency(who.tenantId, `offer_${who.consumerId}_${who.offerId}`, key, 201, () =>
        ops.accept({ ...who, startAt: body.start_at, channel: body.channel, correlationId: correlation(req) }),
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.post<{ Params: { offer_id: string } }>('/v1/consumer/offers/:offer_id/dismiss', async (req, reply) => {
    await onOffer(req, req.params, (who) => ops.dismiss({ ...who, correlationId: correlation(req) }));
    return reply.status(204).send();
  });
}
