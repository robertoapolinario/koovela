import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError, PlatformErrors } from '@koovela/platform-errors';
import type { EngagementPorts } from '../clients/ports.ts';
import type { OwnProfessionalPort } from '../clients/workforce.ts';
import type { Enabled } from '../release-flag.ts';
import { replyToReview } from '../reviews/replies/replies.ts';
import { REPORT_REASONS, reportReview } from '../reviews/reports/reports.ts';
import { listReviewSettings, saveReviewSettings } from '../reviews/settings.ts';
import { reachOf, type Reach } from '../reviews/team/reach.ts';
import { listTeamReviews } from '../reviews/team/team-reviews.ts';
import type { EngagementSpaces } from '../tenant-db.ts';
import type { TeamCaller } from './caller.ts';
import { parseWith } from './problem.ts';

const PATH = '/v1/tenant/reviews';

const instant = z.iso.datetime({ offset: true }).transform((v) => new Date(v));
const ListQuerySchema = z.strictObject({
  branch_id: z.uuid().optional(),
  professional_id: z.uuid().optional(),
  rating_lte: z.coerce.number().int().min(1).max(5).optional(),
  unanswered: z.stringbool().optional(),
  from: instant.optional(),
  to: instant.optional(),
  cursor: z.uuid().optional(),
});
const ParamsSchema = z.object({ review_id: z.uuid() });
const ReplySchema = z.strictObject({ body: z.string().trim().min(1).max(1000) });
const ReportSchema = z.strictObject({ reason: z.enum(REPORT_REASONS), note: z.string().trim().max(500).optional() });
const SettingsSchema = z.strictObject({ business_id: z.uuid(), show_reviews_on_page: z.boolean() });

export interface TeamRouteDeps {
  readonly spaces: EngagementSpaces;
  readonly enabled: () => Promise<Enabled>;
  readonly ports: () => EngagementPorts;
  readonly team: () => OwnProfessionalPort;
  readonly now?: (() => Date) | undefined;
}

/** O estabelecimento acompanha e responde (spec 016, história 3): P24, K05 e KD5. */
export function registerTeamReviewRoutes(app: FastifyInstance, deps: TeamRouteDeps, callerOf: (req: FastifyRequest) => TeamCaller): void {
  const now = deps.now ?? (() => new Date());
  const entry = async (req: FastifyRequest): Promise<TeamCaller> => {
    const caller = callerOf(req);
    if (!(await deps.enabled())(caller.tenantId)) throw PlatformErrors.notFound();
    return caller;
  };
  const reach = (req: FastifyRequest, caller: TeamCaller): Promise<Reach> => reachOf(caller, () => deps.team().ownProfessionalId(caller.tenantId, req.headers));
  /** Só o Proprietário escolhe se as avaliações aparecem (REQ-AVA-010). */
  const owner = async (req: FastifyRequest): Promise<TeamCaller> => {
    const caller = await entry(req);
    if (!caller.roles.includes('owner')) throw new AppError('authz.forbidden', 403);
    return caller;
  };

  app.get(PATH, async (req) => {
    const caller = await entry(req);
    const filter = parseWith(ListQuerySchema, req.query, '/query');
    return listTeamReviews(deps.spaces.tenant(caller.tenantId), await reach(req, caller), filter, now());
  });

  app.put(`${PATH}/:review_id/reply`, async (req) => {
    const caller = await entry(req);
    const params = ParamsSchema.safeParse(req.params);
    if (!params.success) throw PlatformErrors.notFound();
    const { body } = parseWith(ReplySchema, req.body, '/body');
    return replyToReview(deps.spaces, { tenantId: caller.tenantId, accountId: caller.accountId, reach: await reach(req, caller), reviewId: params.data.review_id, body }, now());
  });

  app.post(`${PATH}/:review_id/report`, async (req, reply) => {
    const caller = await entry(req);
    const params = ParamsSchema.safeParse(req.params);
    if (!params.success) throw PlatformErrors.notFound();
    const { reason, note } = parseWith(ReportSchema, req.body, '/body');
    const input = { tenantId: caller.tenantId, accountId: caller.accountId, reach: await reach(req, caller), reviewId: params.data.review_id, reason, note: note || null };
    return reply.status(201).send(await reportReview(deps.spaces, input, now()));
  });

  app.get(`${PATH}/settings`, async (req) => {
    const { tenantId } = await owner(req);
    return { items: await listReviewSettings(deps.spaces, tenantId, await deps.ports().businesses(tenantId)) };
  });

  app.put(`${PATH}/settings`, async (req) => {
    const { tenantId } = await owner(req);
    const input = parseWith(SettingsSchema, req.body, '/body');
    return saveReviewSettings(deps.spaces, tenantId, await deps.ports().businesses(tenantId), input, now());
  });
}
