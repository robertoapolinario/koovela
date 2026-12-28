import fp from 'fastify-plugin';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import type { EngagementPorts, StorefrontPort } from './clients/ports.ts';
import type { OwnProfessionalPort, ProfessionalNamePort } from './clients/workforce.ts';
import { registerModerationRoutes } from './http/admin.ts';
import { AppError } from '@koovela/platform-errors';
import { adminCaller, consumerCaller, publicTenant, requireService, teamCaller, type TeamCaller } from './http/caller.ts';
import { registerConsumerReviewRoutes } from './http/consumer.ts';
import { registerInternalRatingRoutes } from './http/internal.ts';
import { problemHandler } from './http/problem.ts';
import { registerPublicReviewRoutes } from './http/public.ts';
import { registerTeamReviewRoutes } from './http/tenant.ts';
import { recordsCare } from './care-notes/access/records-care.ts';
import { CareAlertsService } from './care-notes/alerts/alerts.ts';
import { CareConsentService } from './care-notes/consent/consent.ts';
import { registerCareAlertRoutes } from './care-notes/http/alerts.ts';
import { registerCareConsentRoutes } from './care-notes/http/consent.ts';
import { registerCareNoteRoutes } from './care-notes/http/notes.ts';
import { CareNotesService } from './care-notes/notes/notes.ts';
import { careNotesEnabled } from './care-notes/release-flag.ts';
import { registerBaseRoutes } from './records/http/base.ts';
import { registerRecordRoutes } from './records/http/record.ts';
import { RecordsService } from './records/record/record.ts';
import { reviewsEnabled, type Enabled } from './release-flag.ts';
import { PublicReviews } from './reviews/public/public-reviews.ts';
import { ReviewSubmission } from './reviews/submit/submit.ts';
import { sharedSpaces, type EngagementSpaces } from './tenant-db.ts';
import { gatewayTokenFromConfig, namesFromConfig, portsFromConfig, serviceTokenFromConfig, teamFromConfig } from './wiring.ts';

export interface EngagementPluginOptions {
  /** Conexão do runtime; o domínio usa a própria porta (`spaces`), que também alcança os schemas de tenant. */
  readonly db?: Kysely<unknown> | undefined;
  readonly spaces?: EngagementSpaces | undefined;
  readonly ports?: EngagementPorts | undefined;
  readonly storefront?: StorefrontPort | undefined;
  readonly team?: OwnProfessionalPort | undefined;
  readonly names?: ProfessionalNamePort | undefined;
  readonly serviceToken?: string | undefined;
  readonly gatewayToken?: string | undefined;
  readonly enabled?: Enabled | undefined;
  readonly careNotesEnabled?: Enabled | undefined;
  readonly careNotesKek?: (() => Buffer) | undefined;
  readonly careAlertsKek?: (() => Buffer) | undefined;
  readonly now?: (() => Date) | undefined;
}

export const engagementPlugin = fp(
  async (app: FastifyInstance, opts: EngagementPluginOptions) => {
    const { enabled } = opts;
    const base = { spaces: opts.spaces ?? sharedSpaces(), enabled: enabled ? async () => enabled : reviewsEnabled };
    const ports = () => opts.ports ?? portsFromConfig();
    const reviews = new ReviewSubmission({ ...base, ports, now: opts.now });
    const publicReviews = new PublicReviews({ ...base, storefront: () => opts.storefront ?? portsFromConfig() });
    const careEnabled = opts.careNotesEnabled ? async () => opts.careNotesEnabled! : careNotesEnabled;
    const careConsent = new CareConsentService({
      spaces: base.spaces,
      enabled: careEnabled,
      ports,
      now: opts.now,
    });
    const careNotes = new CareNotesService({
      spaces: base.spaces,
      consent: careConsent,
      enabled: careEnabled,
      ports,
      names: () => opts.names ?? namesFromConfig(),
      kek: opts.careNotesKek,
      now: opts.now,
    });
    const careAlerts = new CareAlertsService({
      spaces: base.spaces,
      consent: careConsent,
      enabled: careEnabled,
      ports,
      kek: opts.careAlertsKek,
      now: opts.now,
    });
    const recordsDeps = { care: recordsCare, spaces: base.spaces, enabled: careEnabled, ports, now: opts.now };
    const records = new RecordsService(recordsDeps);
    const gatewayToken = () => opts.gatewayToken ?? gatewayTokenFromConfig();
    /** Quem atende é conhecido pela 007: o id na equipe não é o id da conta. O Proprietário não precisa dele. */
    const careTeamCaller = async (req: FastifyRequest): Promise<TeamCaller> => {
      const caller = teamCaller(req, gatewayToken());
      if (!(await careEnabled())(caller.tenantId)) throw new AppError('platform.not_found', 404);
      if (!caller.roles.includes('professional') || caller.roles.includes('owner')) return caller;
      return { ...caller, professionalId: await (opts.team ?? teamFromConfig()).ownProfessionalId(caller.tenantId, req.headers) };
    };
    await app.register(async (sub) => {
      problemHandler(sub);
      registerConsumerReviewRoutes(sub, reviews, (req) => consumerCaller(req, gatewayToken()));
      registerPublicReviewRoutes(sub, publicReviews, (req) => publicTenant(req, gatewayToken()));
      registerTeamReviewRoutes(sub, { ...base, ports, team: () => opts.team ?? teamFromConfig(), now: opts.now }, (req) => teamCaller(req, gatewayToken()));
      registerModerationRoutes(sub, { ...base, ports, names: () => opts.names ?? namesFromConfig(), now: opts.now }, (req) => adminCaller(req, gatewayToken()));
      registerInternalRatingRoutes(sub, base.spaces, (req) => requireService(req, opts.serviceToken ?? serviceTokenFromConfig()));
      registerCareConsentRoutes(sub, {
        service: careConsent,
        consumerCaller: (req) => consumerCaller(req, gatewayToken()),
        teamCaller: (req) => teamCaller(req, gatewayToken()),
        requireService: (req) => requireService(req, opts.serviceToken ?? serviceTokenFromConfig()),
      });
      registerCareNoteRoutes(sub, {
        service: careNotes,
        consumerCaller: (req) => consumerCaller(req, gatewayToken()),
        teamCaller: careTeamCaller,
      });
      registerCareAlertRoutes(sub, {
        service: careAlerts,
        teamCaller: careTeamCaller,
      });
      registerRecordRoutes(sub, {
        service: records,
        teamCaller: careTeamCaller,
      });
      registerBaseRoutes(sub, { service: recordsDeps, teamCaller: careTeamCaller });
    });
  },
  { name: 'koovela-engagement', fastify: '5.x' },
);
