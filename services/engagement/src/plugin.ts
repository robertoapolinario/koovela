import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import type { EngagementPorts, StorefrontPort } from './clients/ports.ts';
import { consumerCaller, publicTenant, requireService } from './http/caller.ts';
import { registerConsumerReviewRoutes } from './http/consumer.ts';
import { registerInternalRatingRoutes } from './http/internal.ts';
import { problemHandler } from './http/problem.ts';
import { registerPublicReviewRoutes } from './http/public.ts';
import { reviewsEnabled, type Enabled } from './release-flag.ts';
import { PublicReviews } from './reviews/public/public-reviews.ts';
import { ReviewSubmission } from './reviews/submit/submit.ts';
import { sharedSpaces, type EngagementSpaces } from './tenant-db.ts';
import { gatewayTokenFromConfig, portsFromConfig, serviceTokenFromConfig } from './wiring.ts';

export interface EngagementPluginOptions {
  /** Conexão do runtime; o domínio usa a própria porta (`spaces`), que também alcança os schemas de tenant. */
  readonly db?: Kysely<unknown> | undefined;
  readonly spaces?: EngagementSpaces | undefined;
  readonly ports?: EngagementPorts | undefined;
  readonly storefront?: StorefrontPort | undefined;
  readonly serviceToken?: string | undefined;
  readonly gatewayToken?: string | undefined;
  readonly enabled?: Enabled | undefined;
  readonly now?: (() => Date) | undefined;
}

export const engagementPlugin = fp(
  async (app: FastifyInstance, opts: EngagementPluginOptions) => {
    const { enabled } = opts;
    const base = { spaces: opts.spaces ?? sharedSpaces(), enabled: enabled ? async () => enabled : reviewsEnabled };
    const reviews = new ReviewSubmission({ ...base, ports: () => opts.ports ?? portsFromConfig(), now: opts.now });
    const publicReviews = new PublicReviews({ ...base, storefront: () => opts.storefront ?? portsFromConfig() });
    const gatewayToken = () => opts.gatewayToken ?? gatewayTokenFromConfig();
    await app.register(async (sub) => {
      problemHandler(sub);
      registerConsumerReviewRoutes(sub, reviews, (req) => consumerCaller(req, gatewayToken()));
      registerPublicReviewRoutes(sub, publicReviews, (req) => publicTenant(req, gatewayToken()));
      registerInternalRatingRoutes(sub, base.spaces, (req) => requireService(req, opts.serviceToken ?? serviceTokenFromConfig()));
    });
  },
  { name: 'koovela-engagement', fastify: '5.x' },
);
