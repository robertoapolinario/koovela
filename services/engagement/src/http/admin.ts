import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { PlatformErrors } from '@koovela/platform-errors';
import type { EngagementPorts } from '../clients/ports.ts';
import type { ProfessionalNamePort } from '../clients/workforce.ts';
import type { Enabled } from '../release-flag.ts';
import type { AdminCaller } from '../reviews/moderation/audit.ts';
import { decideModeration } from '../reviews/moderation/decide.ts';
import { listModerationQueue, moderationAvailable } from '../reviews/moderation/list.ts';
import { currentTerms, listTermsVersions, saveTerms } from '../reviews/screening/terms.ts';
import type { EngagementSpaces } from '../tenant-db.ts';
import { parseWith } from './problem.ts';

const PATH = '/v1/admin/reviews';

const QuerySchema = z.strictObject({ kind: z.enum(['held', 'reported']).optional() });
const ParamsSchema = z.object({ review_id: z.uuid() });
const DecisionSchema = z.strictObject({ decision: z.enum(['publish', 'keep', 'remove']), reason: z.string().trim().min(1).max(1000) });
const term = z.string().trim().min(2).max(60);
const TermsSchema = z.strictObject({
  base_version: z.number().int().min(1),
  offensive: z.array(term).max(1000),
  health: z.array(term).max(1000),
  spike_min: z.number().int().min(1).max(1000),
});

export interface AdminRouteDeps {
  readonly spaces: EngagementSpaces;
  readonly enabled: () => Promise<Enabled>;
  readonly ports: () => EngagementPorts;
  readonly names: () => ProfessionalNamePort;
  readonly now?: (() => Date) | undefined;
}

/** Fila de moderação e termos da triagem, só para o perfil Suporte da Gestão (spec 016, história 4): G30 e G31. */
export function registerModerationRoutes(app: FastifyInstance, deps: AdminRouteDeps, callerOf: (req: FastifyRequest) => AdminCaller): void {
  const now = deps.now ?? (() => new Date());
  const { spaces } = deps;
  const entry = async (req: FastifyRequest): Promise<{ caller: AdminCaller; enabled: Enabled }> => {
    const caller = callerOf(req);
    const enabled = await deps.enabled();
    if (!(await moderationAvailable(spaces, enabled))) throw PlatformErrors.notFound();
    return { caller, enabled };
  };

  app.get(`${PATH}/moderation`, async (req) => {
    const { enabled } = await entry(req);
    const { kind } = parseWith(QuerySchema, req.query, '/query');
    return listModerationQueue({ spaces, enabled, businesses: (tenantId) => deps.ports().businesses(tenantId), names: deps.names() }, kind);
  });

  app.post(`${PATH}/:review_id/decision`, async (req, reply) => {
    const { caller, enabled } = await entry(req);
    const params = ParamsSchema.safeParse(req.params);
    if (!params.success) throw PlatformErrors.notFound();
    const input = parseWith(DecisionSchema, req.body, '/body');
    await decideModeration({ spaces, enabled }, caller, { reviewId: params.data.review_id, ...input }, now());
    return reply.status(204).send();
  });

  app.get(`${PATH}/terms`, async (req) => {
    await entry(req);
    return { current: await currentTerms(spaces.global), versions: await listTermsVersions(spaces.global) };
  });

  app.put(`${PATH}/terms`, async (req) => {
    const { caller } = await entry(req);
    const { base_version, ...terms } = parseWith(TermsSchema, req.body, '/body');
    return saveTerms(spaces.global, caller, base_version, terms, now());
  });
}
