import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { Kysely } from 'kysely';
import { verifyOtpAndSignIn } from './consumer/stage1.ts';
import type { IdentityCrypto } from './crypto.ts';
import type { IdentityDb } from './db.ts';
import { authRoutes } from './http/auth.ts';
import { internalRoutes } from './http/internal.ts';
import { consumerRoutes } from './http/consumer.ts';
import { gatewayInternalRoutes } from './http/gateway-internal.ts';
import { authzContextOf } from './authz/context.ts';
import { recordPrivileged } from './authz/privileged.ts';
import { confirmEmail, getProfile, updateProfile } from './consumer/stage2.ts';
import { preRegisterConsumer } from './consumer/pre-register.ts';
import { recordOtpRequest, registerSmsBudgetGauges, type SmsBudgetSource } from './metrics.ts';
import { deliveryOf, recordDelivery } from './otp/delivery.ts';
import type { LimitDeps } from './otp/rate-limit.ts';
import { requestOtp } from './otp/request.ts';
import { refreshSession } from './sessions/refresh.ts';
import type { RevocationList } from './sessions/revoke.ts';
import { jwksOf, type SigningKey } from './sessions/tokens.ts';
import { cryptoFor, gatewayTokenFromConfig, limitsFromConfig, serviceTokenFromConfig, smsBudgetFromConfig, sharedRedis, signingKeysFromConfig, webhookSecretFromConfig } from './wiring.ts';

export interface IdentityPluginOptions {
  /** Conexão do `identity` em `koovela_identity` (DomainModule.database, com o guarda de PII). */
  readonly db: Kysely<IdentityDb>;
  /** Chaves de assinatura (a primeira assina; todas aparecem no JWKS). Padrão: da configuração. */
  readonly signingKeys?: readonly SigningKey[];
  /** Testes: dependências prontas (senão, da configuração). */
  readonly crypto?: IdentityCrypto;
  readonly limits?: LimitDeps;
  readonly revoked?: RevocationList;
  readonly webhookSecret?: string;
  readonly serviceToken?: string;
  /** Credencial do gateway (aceitar `X-Koovela-Actor`). Padrão: GATEWAY_SERVICE_TOKEN. */
  readonly gatewayToken?: string;
  readonly otpMinDurationMs?: number;
  /** Medidas do teto de SMS (T032); `false` nos testes que não as usam. Padrão: da configuração. */
  readonly smsBudget?: SmsBudgetSource | false;
}

/**
 * Plugin do domínio carregado pelo `core` (D44):
 *   - interno (só pela rede dos hosts; o gateway responde 404 a /v1/internal vindo da borda): o JWKS
 *     que o gateway usa para validar os JWT (T014/T016);
 *   - interno com credencial de serviço: pré-cadastro do consumidor (T091);
 *   - público: OTP, confirmação, refresh e webhook de entrega do SMS (US1, T030).
 */
export const identityPlugin = fp(
  async (app: FastifyInstance, opts: IdentityPluginOptions) => {
    const keys = (): readonly SigningKey[] => opts.signingKeys ?? signingKeysFromConfig();
    const crypto = () => (opts.crypto ? Promise.resolve(opts.crypto) : cryptoFor(opts.db));
    let limits: LimitDeps | undefined = opts.limits;
    const revoked = (): RevocationList => opts.revoked ?? sharedRedis();
    if (opts.smsBudget !== false) registerSmsBudgetGauges(opts.smsBudget ?? smsBudgetFromConfig());

    app.get('/v1/internal/identity/jwks', async (_req, reply) => {
      void reply.header('cache-control', 'public, max-age=300');
      return jwksOf(keys());
    });

    // US4: contexto de autorização e registro privilegiado para o gateway (T043/T045).
    await app.register(gatewayInternalRoutes, {
      gatewayToken: () => opts.gatewayToken ?? gatewayTokenFromConfig(),
      service: {
        context: (actor) => authzContextOf(opts.db, actor),
        async record(actor, entry) {
          const ctx = await authzContextOf(opts.db, actor);
          return recordPrivileged(opts.db, actor, actor.kind === 'support' ? ctx.subject_id : actor.subject_id, entry);
        },
      },
    });

    // US2: perfil e etapa 2 do consumidor (T036) e confirmação de e-mail (T035).
    await app.register(consumerRoutes, {
      gatewayToken: () => opts.gatewayToken ?? gatewayTokenFromConfig(),
      service: {
        get: async (id) => getProfile({ db: opts.db, crypto: await crypto() }, id),
        update: async (id, patch) => updateProfile({ db: opts.db, crypto: await crypto() }, id, patch),
        confirmEmail: async (token) => confirmEmail({ db: opts.db, crypto: await crypto() }, token),
      },
    });

    // T091: pré-cadastro pela equipe (spec 009), com credencial de serviço, num escopo próprio.
    await app.register(internalRoutes, {
      token: () => opts.serviceToken ?? serviceTokenFromConfig(),
      service: { preRegister: async (input) => preRegisterConsumer({ db: opts.db, crypto: await crypto() }, input) },
    });

    await app.register(authRoutes, {
      webhookSecret: () => opts.webhookSecret ?? webhookSecretFromConfig(),
      service: {
        async requestOtp(input) {
          limits ??= limitsFromConfig();
          try {
            const r = await requestOtp({ db: opts.db, crypto: await crypto(), limits, minDurationMs: opts.otpMinDurationMs }, input);
            recordOtpRequest('accepted');
            return r;
          } catch (e) {
            const code = (e as { code?: string }).code;
            recordOtpRequest(code === 'identity.otp_rate_limited' ? 'rate_limited' : code === 'identity.turnstile_required' ? 'turnstile_required' : 'invalid');
            throw e;
          }
        },
        verifyOtp: async (input) => verifyOtpAndSignIn({ db: opts.db, crypto: await crypto(), key: keys()[0] as SigningKey }, input),
        delivery: (id) => deliveryOf(opts.db, id),
        refresh: (token) => refreshSession({ db: opts.db, key: keys()[0] as SigningKey, revoked: revoked() }, token),
        deliveryStatus: (ref, status) => recordDelivery(opts.db, ref, status),
      },
    });
  },
  { name: 'koovela-identity', fastify: '5.x' },
);
