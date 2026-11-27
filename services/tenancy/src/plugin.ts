import fp from 'fastify-plugin';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';

/**
 * Plugin do domínio carregado pelo runtime `core` (D44). Vazio na Fase 1 da spec 002:
 * as rotas `/v1/internal/tenancy` (T032, T061) e `/v1/admin/tenancy` (T071) chegam nas histórias.
 */
export const tenancyPlugin = fp(
  // eslint-disable-next-line @typescript-eslint/require-await -- rotas registradas a partir da US1
  async (_app: FastifyInstance, _opts: { db: Kysely<unknown> }) => {},
  { name: 'koovela-tenancy', fastify: '5.x' },
);
