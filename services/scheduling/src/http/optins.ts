import { verifyOfferUnsubscribe, type OfferChannel } from '@koovela/platform-crypto';
import { AppError } from '@koovela/platform-errors';
import { trustedActor } from '@koovela/platform-tenancy';
import { currentContext } from '@koovela/platform-tenant-context';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { SchedulingPorts } from '../clients/index.ts';
import { listOfferOptins, offerOptinFor, setOfferOptins, unsubscribeOfferOptin, type OfferOptinView, type OptinDeps, type SetOptinsInput } from '../idle/optin.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { parseWith } from './problem.ts';

/** `OfferOptinsInput` do contrato waitlist-idle.openapi.yaml. WhatsApp não existe aqui (CONST 5). */
const putBody = z.strictObject({
  business_id: z.uuid(),
  channels: z.array(z.enum(['push', 'sms', 'email'])).max(3),
  text_version: z.string().regex(/^[a-z0-9.-]{1,40}$/),
  device: z.enum(['consumer_app', 'consumer_web']).default('consumer_web'),
});
const listQuery = z.object({ business_id: z.uuid().optional() });

/** Operações usadas pelas rotas; injetáveis para o teste de contrato. */
export interface OptinOps {
  list(consumerId: string): Promise<readonly OfferOptinView[]>;
  forBusiness(consumerId: string, businessId: string): Promise<OfferOptinView | null>;
  set(input: SetOptinsInput): Promise<OfferOptinView>;
  unsubscribe(target: { readonly tenantId: string; readonly consumerId: string; readonly businessId: string; readonly channel: OfferChannel }, correlationId: string): Promise<void>;
}

export interface OptinRoutesOptions {
  readonly spaces: SchedulingSpaces;
  readonly ports: SchedulingPorts;
  readonly gatewayToken: () => string | undefined;
  readonly releaseIdleOn: (ctx: { readonly tenantId?: string | undefined }) => boolean;
  /** Segredo do link de descadastro; sem ele, nenhum link vale. */
  readonly unsubscribeSecret: () => string | undefined;
  readonly now?: (() => Date) | undefined;
  readonly ops?: OptinOps | undefined;
}

function defaultOps(opts: OptinRoutesOptions): OptinOps {
  const deps: OptinDeps = { spaces: opts.spaces, ports: opts.ports, released: (tenantId) => opts.releaseIdleOn({ tenantId }), now: opts.now };
  return {
    list: (consumerId) => listOfferOptins(deps, consumerId),
    forBusiness: (consumerId, businessId) => offerOptinFor(deps, consumerId, businessId),
    set: (input) => setOfferOptins(deps, input),
    unsubscribe: (target, correlationId) => unsubscribeOfferOptin(deps, target, correlationId),
  };
}

/** Consentimento de ofertas (spec 014, T035; REQ-FIL-040 a 042). */
export function registerOfferOptinRoutes(app: FastifyInstance, opts: OptinRoutesOptions): void {
  const ops = opts.ops ?? defaultOps(opts);
  const correlation = (req: FastifyRequest) => currentContext()?.correlation_id ?? req.id;
  const requireConsumer = (req: FastifyRequest): string => {
    const actor = trustedActor(req.headers, opts.gatewayToken());
    if (!actor || actor.kind !== 'consumer') throw new AppError('platform.unauthorized', 401);
    return actor.subject_id;
  };

  app.get('/v1/consumer/offer-optins', async (req) => {
    const consumerId = requireConsumer(req);
    const { business_id: businessId } = parseWith(listQuery, req.query, '/query');
    if (!businessId) return { items: await ops.list(consumerId) };
    const one = await ops.forBusiness(consumerId, businessId);
    return { items: one ? [one] : [] };
  });

  app.put('/v1/consumer/offer-optins', async (req) => {
    const consumerId = requireConsumer(req);
    const body = parseWith(putBody, req.body, '/body');
    return ops.set({ consumerId, businessId: body.business_id, channels: [...new Set(body.channels)], textVersion: body.text_version, device: body.device, correlationId: correlation(req) });
  });

  app.post<{ Params: { signed: string } }>('/v1/public/offer-optins/unsubscribe/:signed', async (req, reply) => {
    const secret = opts.unsubscribeSecret();
    const target = secret ? verifyOfferUnsubscribe(req.params.signed, secret) : null;
    if (!target) throw new AppError('optin.invalid_signature', 400);
    await ops.unsubscribe(target, correlation(req));
    return reply.status(204).send();
  });
}
