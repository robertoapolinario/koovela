import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import type { EngagementPorts } from './clients/ports.ts';
import { consumerCaller } from './http/caller.ts';
import { registerConsumerReviewRoutes } from './http/consumer.ts';
import { problemHandler } from './http/problem.ts';
import { reviewsEnabled, type Enabled } from './release-flag.ts';
import { ReviewSubmission } from './reviews/submit/submit.ts';
import { sharedSpaces, type EngagementSpaces } from './tenant-db.ts';
import { gatewayTokenFromConfig, portsFromConfig } from './wiring.ts';

export interface EngagementPluginOptions {
  /** Conexão do runtime; o domínio usa a própria porta (`spaces`), que também alcança os schemas de tenant. */
  readonly db?: Kysely<unknown> | undefined;
  readonly spaces?: EngagementSpaces | undefined;
  readonly ports?: EngagementPorts | undefined;
  readonly gatewayToken?: string | undefined;
  readonly enabled?: Enabled | undefined;
  readonly now?: (() => Date) | undefined;
}

export const engagementPlugin = fp(
  async (app: FastifyInstance, opts: EngagementPluginOptions) => {
    const { enabled } = opts;
    const reviews = new ReviewSubmission({
      spaces: opts.spaces ?? sharedSpaces(),
      ports: () => opts.ports ?? portsFromConfig(),
      enabled: enabled ? async () => enabled : reviewsEnabled,
      now: opts.now,
    });
    await app.register(async (sub) => {
      problemHandler(sub);
      registerConsumerReviewRoutes(sub, reviews, (req) => consumerCaller(req, opts.gatewayToken ?? gatewayTokenFromConfig()));
    });
  },
  { name: 'koovela-engagement', fastify: '5.x' },
);
