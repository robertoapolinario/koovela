import type { FastifyInstance } from 'fastify';
import { AppError } from '@koovela/platform-errors';
import { currentContext } from '@koovela/platform-tenant-context';
import { z } from 'zod';
import type { AppointmentView } from '../appointments/view.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { Caller } from '../context.ts';
import type { NoteCrypto } from '../crypto.ts';
import { getWaitlistSettings, setWaitlistSettings, type WaitlistSettingsView } from '../waitlist/settings.ts';
import { bookFromWaitlist, listBranchWaitlist, type BookFromWaitlistInput, type BranchWaitlistView } from '../waitlist/staff.ts';
import { assertRoles, tenantCaller } from './caller.ts';
import { createIdempotencyStore } from './idempotency.ts';
import { parseWith } from './problem.ts';
import type { WaitlistRoutesOptions } from './waitlist.ts';

const uuid = z.uuid();
const idemHeader = z.string().min(1).max(128);
const listQuery = z.strictObject({ branch_id: uuid, date: z.iso.date().optional() });
const bookBody = z.strictObject({ start: z.iso.datetime({ offset: true }), professional_id: uuid.optional() });
const settingsQuery = z.strictObject({ business_id: uuid });
const settingsBody = z.strictObject({ business_id: uuid, auto_offer_enabled: z.boolean() });

const STAFF_ROLES = ['receptionist', 'manager', 'owner', 'support'] as const;

/** Operações da equipe usadas pelas rotas; injetáveis para o teste de contrato. */
export interface WaitlistStaffOps {
  list(c: Caller, input: { readonly branchId: string; readonly date?: string | undefined }): Promise<BranchWaitlistView>;
  book(c: Caller, input: BookFromWaitlistInput): Promise<AppointmentView>;
  readSettings(tenantId: string, businessId: string): Promise<WaitlistSettingsView>;
  saveSettings(c: Caller, input: WaitlistSettingsView): Promise<WaitlistSettingsView>;
}

export interface WaitlistStaffRoutesOptions extends Omit<WaitlistRoutesOptions, 'ops'> {
  readonly getNoteCrypto: () => NoteCrypto;
  readonly cache?: FreeTimeCache | undefined;
  readonly ops?: WaitlistStaffOps | undefined;
}

function defaultOps(opts: WaitlistStaffRoutesOptions): WaitlistStaffOps {
  const deps = (tenantId: string) => ({ tenant: opts.spaces.tenant(tenantId), ports: opts.ports, tenancy: opts.ports.tenancy, cache: opts.cache, now: opts.now });
  return {
    list: (c, input) => listBranchWaitlist(deps(c.tenantId), c, input),
    book: (c, input) =>
      bookFromWaitlist({ ...deps(c.tenantId), platform: opts.spaces.platform, projections: opts.spaces.projections, noteCrypto: opts.getNoteCrypto(), getRedis: opts.getRedis }, c, input),
    readSettings: (tenantId, businessId) => getWaitlistSettings(deps(tenantId), tenantId, businessId),
    saveSettings: (c, input) => setWaitlistSettings(deps(c.tenantId), c, input),
  };
}

/** Rotas da fila para a equipe, P07 (spec 014, T024). */
export function registerWaitlistStaffRoutes(app: FastifyInstance, opts: WaitlistStaffRoutesOptions): void {
  const ops = opts.ops ?? defaultOps(opts);
  const idempotency = createIdempotencyStore(opts.getRedis);
  const callerWith = (req: Parameters<typeof tenantCaller>[0], roles: readonly string[]): Caller => {
    const c = tenantCaller(req, opts.gatewayToken());
    if (!opts.releaseWaitlistOn({ tenantId: c.tenantId })) throw new AppError('platform.not_found', 404);
    assertRoles(c, roles);
    return c;
  };

  app.get('/v1/tenant/waitlist', async (req) => {
    const c = callerWith(req, STAFF_ROLES);
    const q = parseWith(listQuery, req.query, '/query');
    return ops.list(c, { branchId: q.branch_id, date: q.date });
  });

  app.post<{ Params: { entry_id: string } }>('/v1/tenant/waitlist/:entry_id/book', async (req, reply) => {
    const c = callerWith(req, STAFF_ROLES);
    const entryId = parseWith(uuid, req.params.entry_id, '/params/entry_id');
    const key = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(bookBody, req.body, '/body');
    const out = await idempotency.withIdempotency(c.tenantId, `waitlist_book_${entryId}`, key, 201, () =>
      ops.book(c, { entryId, startIso: body.start, professionalId: body.professional_id, correlationId: currentContext()?.correlation_id ?? req.id }),
    );
    return reply.status(out.status).send(out.body);
  });

  app.get('/v1/tenant/waitlist/settings', async (req) => {
    const c = callerWith(req, STAFF_ROLES);
    return ops.readSettings(c.tenantId, parseWith(settingsQuery, req.query, '/query').business_id);
  });

  app.put('/v1/tenant/waitlist/settings', async (req) => {
    const c = callerWith(req, ['owner']);
    return ops.saveSettings(c, parseWith(settingsBody, req.body, '/body'));
  });
}
