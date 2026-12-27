import { AppError } from '@koovela/platform-errors';
import { trustedActor } from '@koovela/platform-tenancy';
import { currentContext } from '@koovela/platform-tenant-context';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { SchedulingPorts } from '../clients/index.ts';
import { listOpenOffers, type OfferView } from '../offers/accept.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import {
  joinWaitlist,
  leaveWaitlist,
  listTenantWaitlist,
  waitlistEntryTenant,
  waitlistTenantsOf,
  type JoinWaitlistInput,
  type WaitlistDeps,
  type WaitlistEntryView,
} from '../waitlist/entry.ts';
import { offerOptinTenantsOf } from '../idle/optin.ts';
import { publicTenant } from './caller.ts';
import { createIdempotencyStore } from './idempotency.ts';
import { parseWith } from './problem.ts';

const uuid = z.uuid();
const idemHeader = z.string().min(1).max(128);
const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** `WaitlistInput` do contrato waitlist-idle.openapi.yaml. */
const joinBody = z.strictObject({
  branch_id: uuid,
  item_kind: z.enum(['service', 'combo']),
  item_id: uuid,
  professional_id: uuid.nullable().optional(),
  period_from: z.iso.date(),
  period_to: z.iso.date(),
  day_window: z.strictObject({ from: localTime, to: localTime }).nullable().optional(),
});

/** Operações da fila usadas pelas rotas; injetáveis para o teste de contrato. */
export interface WaitlistOps {
  join(input: JoinWaitlistInput): Promise<WaitlistEntryView>;
  tenantsOf(consumerId: string): Promise<readonly string[]>;
  /** Tenants em que a pessoa escolheu receber ofertas de horário ocioso (US4). */
  idleTenantsOf?(consumerId: string): Promise<readonly string[]>;
  list(tenantId: string, consumerId: string): Promise<readonly WaitlistEntryView[]>;
  tenantOfEntry(consumerId: string, entryId: string): Promise<string | null>;
  leave(input: { readonly tenantId: string; readonly consumerId: string; readonly entryId: string; readonly correlationId: string }): Promise<void>;
  /** Vagas ofertadas ainda no prazo (US2). */
  offers?(tenantId: string, consumerId: string): Promise<readonly OfferView[]>;
}

export interface WaitlistRoutesOptions {
  readonly spaces: SchedulingSpaces;
  readonly ports: SchedulingPorts;
  readonly getRedis: () => Promise<Redis | null>;
  readonly gatewayToken: () => string | undefined;
  readonly releaseWaitlistOn: (ctx: { readonly tenantId?: string | undefined }) => boolean;
  /** Liberação do horário ocioso; sem ela, só as ofertas da fila aparecem. */
  readonly releaseIdleOn?: ((ctx: { readonly tenantId?: string | undefined }) => boolean) | undefined;
  readonly now?: (() => Date) | undefined;
  readonly ops?: WaitlistOps | undefined;
}

function defaultOps(opts: WaitlistRoutesOptions): WaitlistOps {
  const deps = (tenantId: string): WaitlistDeps => ({ tenant: opts.spaces.tenant(tenantId), platform: opts.spaces.platform, ports: opts.ports, now: opts.now });
  return {
    offers: (tenantId, consumerId) => listOpenOffers(deps(tenantId), tenantId, consumerId),
    join: (input) => joinWaitlist(deps(input.tenantId), input),
    tenantsOf: (consumerId) => waitlistTenantsOf(opts.spaces.platform, consumerId),
    idleTenantsOf: (consumerId) => offerOptinTenantsOf(opts.spaces.platform, consumerId),
    list: (tenantId, consumerId) => listTenantWaitlist(deps(tenantId), tenantId, consumerId),
    tenantOfEntry: (consumerId, entryId) => waitlistEntryTenant(opts.spaces.platform, consumerId, entryId),
    leave: (input) => leaveWaitlist(deps(input.tenantId), input),
  };
}

/** Tenants em que a pessoa pode ter uma oferta: onde está na fila e onde escolheu receber ofertas. */
export async function offerTenantsOf(
  ops: Pick<WaitlistOps, 'tenantsOf' | 'idleTenantsOf'>,
  released: Pick<WaitlistRoutesOptions, 'releaseWaitlistOn' | 'releaseIdleOn'>,
  consumerId: string,
): Promise<string[]> {
  const waiting = (await ops.tenantsOf(consumerId)).filter((tenantId) => released.releaseWaitlistOn({ tenantId }));
  const { releaseIdleOn } = released;
  const idle = releaseIdleOn ? ((await ops.idleTenantsOf?.(consumerId)) ?? []).filter((tenantId) => releaseIdleOn({ tenantId })) : [];
  return [...new Set([...waiting, ...idle])];
}

/** Rotas da fila de espera (spec 014, T012). */
export function registerWaitlistRoutes(app: FastifyInstance, opts: WaitlistRoutesOptions): void {
  const ops = opts.ops ?? defaultOps(opts);
  const idempotency = createIdempotencyStore(opts.getRedis);

  const requireConsumer = (req: FastifyRequest): string => {
    const actor = trustedActor(req.headers, opts.gatewayToken());
    if (!actor || actor.kind !== 'consumer') throw new AppError('platform.unauthorized', 401);
    return actor.subject_id;
  };
  const assertReleased = (tenantId: string): void => {
    if (!opts.releaseWaitlistOn({ tenantId })) throw new AppError('platform.not_found', 404);
  };
  const correlation = (req: FastifyRequest) => currentContext()?.correlation_id ?? req.id;

  app.post<{ Params: { slug: string } }>('/v1/consumer/businesses/:slug/waitlist', async (req, reply) => {
    const tenantId = publicTenant(req, opts.gatewayToken());
    assertReleased(tenantId);
    const consumerId = requireConsumer(req);
    const key = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(joinBody, req.body, '/body');
    const out = await idempotency.withIdempotency(tenantId, `waitlist_${consumerId}`, key, 201, () =>
      ops.join({
        tenantId,
        slug: req.params.slug,
        consumerId,
        branchId: body.branch_id,
        itemKind: body.item_kind,
        itemId: body.item_id,
        professionalId: body.professional_id ?? null,
        periodFrom: body.period_from,
        periodTo: body.period_to,
        dayWindow: body.day_window ?? null,
        correlationId: correlation(req),
      }),
    );
    return reply.status(out.status).send(out.body);
  });

  app.get('/v1/consumer/waitlist', async (req) => {
    const consumerId = requireConsumer(req);
    const tenants = (await ops.tenantsOf(consumerId)).filter((tenantId) => opts.releaseWaitlistOn({ tenantId }));
    const offerTenants = await offerTenantsOf(ops, opts, consumerId);
    const [items, offers] = await Promise.all([
      Promise.all(tenants.map((tenantId) => ops.list(tenantId, consumerId))),
      Promise.all(offerTenants.map((tenantId) => ops.offers?.(tenantId, consumerId) ?? [])),
    ]);
    return {
      items: items.flat().sort((a, b) => a.queued_at.localeCompare(b.queued_at)),
      ...(offers.flat().length > 0 ? { offers: offers.flat().sort((a, b) => a.expires_at.localeCompare(b.expires_at)) } : {}),
    };
  });

  app.delete<{ Params: { entry_id: string } }>('/v1/consumer/waitlist/:entry_id', async (req, reply) => {
    const consumerId = requireConsumer(req);
    const entryId = parseWith(uuid, req.params.entry_id, '/params/entry_id');
    const tenantId = await ops.tenantOfEntry(consumerId, entryId);
    if (!tenantId) throw new AppError('platform.not_found', 404);
    // Sem conferir a liberação: quem já entrou pode sair mesmo com a função desligada.
    await ops.leave({ tenantId, consumerId, entryId, correlationId: correlation(req) });
    return reply.status(204).send();
  });
}
