import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { Kysely } from 'kysely';

export interface IdentityPluginOptions {
  /** Conexão do `identity` em `koovela_identity` (DomainModule.database). */
  readonly db: Kysely<unknown>;
}

/** Plugin do domínio carregado pelo `core` (D44). As rotas do identity.openapi.yaml chegam nas histórias. */
export const identityPlugin = fp(async (_app: FastifyInstance, _opts: IdentityPluginOptions) => {}, { name: 'koovela-identity', fastify: '5.x' });
