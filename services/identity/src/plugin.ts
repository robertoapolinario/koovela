import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { Kysely } from 'kysely';
import { loadKeys } from '@koovela/platform-config';
import type { IdentityDb } from './db.ts';
import { jwksOf, signingKeyFrom, type SigningKey } from './sessions/tokens.ts';

export interface IdentityPluginOptions {
  /** Conexão do `identity` em `koovela_identity` (DomainModule.database, com o guarda de PII). */
  readonly db: Kysely<IdentityDb>;
  /** Chaves de assinatura (a primeira assina; todas aparecem no JWKS). Padrão: da configuração. */
  readonly signingKeys?: readonly SigningKey[];
}

/**
 * Plugin do domínio carregado pelo `core` (D44). Rotas internas (só pela rede dos hosts; o gateway
 * responde 404 a /v1/internal vindo da borda): o JWKS que o gateway usa para validar os JWT
 * (spec 003, T014/T016). As rotas do identity.openapi.yaml chegam nas histórias.
 */
export const identityPlugin = fp(
  async (app: FastifyInstance, opts: IdentityPluginOptions) => {
    const keys = (): readonly SigningKey[] => {
      if (opts.signingKeys) return opts.signingKeys;
      const cfg = loadKeys(['JWT_SIGNING_KEY_REF', 'JWT_KID']);
      if (!cfg.JWT_SIGNING_KEY_REF) throw new Error('JWT_SIGNING_KEY_REF ausente');
      return [signingKeyFrom(cfg.JWT_SIGNING_KEY_REF, cfg.JWT_KID)];
    };
    app.get('/v1/internal/identity/jwks', async (_req, reply) => {
      void reply.header('cache-control', 'public, max-age=300');
      return jwksOf(keys());
    });
  },
  { name: 'koovela-identity', fastify: '5.x' },
);
