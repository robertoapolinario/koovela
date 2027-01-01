import { z } from 'zod';

export type ConfigGroup = 'process' | 'database' | 'queue_cache' | 'observability' | 'edge' | 'payments';

export interface KeySpec {
  readonly schema: z.ZodType;
  readonly group: ConfigGroup;
  readonly description: string;
  /** Chave secreta: vem do Docker secret ou do cofre no dev e em produção e nunca é logada. */
  readonly secret?: boolean;
  readonly example?: string;
}

const csv = z
  .string()
  .optional()
  .transform((s) => (s ?? '').split(',').map((x) => x.trim()).filter(Boolean));

/**
 * Esquema único de configuração (data-model §2). Nenhuma chave é lida fora daqui (REQ-FND-080).
 * As credenciais de banco por domínio (`MYSQL_USER_<DOMINIO>`, `MYSQL_PASSWORD_<DOMINIO>`) são
 * resolvidas por `domainDbCredentials`.
 */
export const keys = {
  KOOVELA_ENV: {
    schema: z.enum(['local', 'test', 'dev', 'production']),
    group: 'process',
    description: 'Ambiente em execução',
    example: 'local',
  },
  KOOVELA_PROCESS: {
    schema: z.enum(['gateway', 'core', 'workers']),
    group: 'process',
    description: 'Processo implantável (D44)',
    example: 'core',
  },
  KOOVELA_DOMAINS: {
    schema: csv,
    group: 'process',
    description: 'Domínios carregados pelo processo, separados por vírgula',
    example: 'platform',
  },
  KOOVELA_VERSION: {
    schema: z.string().default('0.0.0-local'),
    group: 'process',
    description: 'Versão de release em execução (AAAA.MM.DD-sha7)',
    example: '0.0.0-local',
  },
  LOG_LEVEL: {
    schema: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    group: 'process',
    description: 'Nível de log',
    example: 'info',
  },
  HTTP_PORT: {
    schema: z.coerce.number().int().min(1).max(65535).default(8080),
    group: 'process',
    description: 'Porta HTTP do processo',
    example: '8080',
  },
  MYSQL_HOST: { schema: z.string().min(1), group: 'database', description: 'Host do MySQL', example: 'mysql' },
  MYSQL_PORT: {
    schema: z.coerce.number().int().default(3306),
    group: 'database',
    description: 'Porta do MySQL',
    example: '3306',
  },
  MYSQL_MIGRATOR_USER: {
    schema: z.string().optional(),
    group: 'database',
    description: 'Usuário do executor de migrações (koovela_migrator, com DDL só em t_*, r_*, o_* e koovela_*; spec 002)',
    example: 'koovela_migrator',
  },
  MYSQL_MIGRATOR_PASSWORD: {
    schema: z.string().optional(),
    group: 'database',
    description: 'Senha do usuário de migrações',
    secret: true,
  },
  MIGRATION_PARALLELISM: {
    schema: z.coerce.number().int().min(1).max(64).default(8),
    group: 'database',
    description: 'Schemas de tenant migrados em paralelo pelo executor (spec 002, R4)',
    example: '8',
  },
  MIGRATION_TENANT_TIMEOUT_MS: {
    schema: z.coerce.number().int().min(1000).default(300_000),
    group: 'database',
    description: 'Tempo limite da migração por tenant, em ms; ao estourar, o tenant fica migration_pending (spec 002)',
    example: '300000',
  },
  MIGRATION_CANARY_PCT: {
    schema: z.coerce.number().int().min(1).max(100).default(5),
    group: 'database',
    description: 'Percentual dos tenants ativos no grupo canário, mínimo de 1 tenant (REQ-TEN-034)',
    example: '5',
  },
  MYSQL_ROOT_PASSWORD: {
    schema: z.string().optional(),
    group: 'database',
    description: 'Senha root do MySQL, só no host de dados (restauração de um tenant: binlog e troca de tabelas; spec 002)',
    secret: true,
  },
  RESTORE_TOOLS_IMAGE: {
    schema: z.string().regex(/@sha256:[a-f0-9]{64}$/).optional(),
    group: 'database',
    description: 'Imagem restore-tools por digest (MySQL temporário com mysqlbinlog) para restaurar um tenant (spec 002, R10)',
  },
  RESTORE_MYSQL_CONTAINER: {
    schema: z.string().regex(/^[a-z0-9][a-z0-9_.-]*$/).default('koovela-data-mysql-1'),
    group: 'database',
    description: 'Contêiner do MySQL principal no host de dados, alvo da restauração',
    example: 'koovela-data-mysql-1',
  },
  TENANT_SCHEMA_LIMIT: {
    schema: z.coerce.number().int().min(1).default(1000),
    group: 'database',
    description: 'Limite operacional de schemas de tenant por instância; alerta em 80% (REQ-TEN-053, R11)',
    example: '1000',
  },
  RABBITMQ_URL: {
    schema: z.string().url(),
    group: 'queue_cache',
    description: 'URL do RabbitMQ',
    secret: true,
    example: 'amqp://koovela:koovela@rabbitmq:5672',
  },
  REDIS_URL: {
    schema: z.string().url(),
    group: 'queue_cache',
    description: 'URL do Redis',
    secret: true,
    example: 'redis://redis:6379',
  },
  OTEL_EXPORTER_OTLP_ENDPOINT: {
    schema: z.string().url().optional(),
    group: 'observability',
    description: 'Endpoint OTLP do OpenTelemetry Collector (vazio desliga a exportação)',
    example: '',
  },
  SENTRY_DSN: {
    schema: z.string().url().optional(),
    group: 'observability',
    description: 'DSN do Sentry (opcional)',
    secret: true,
    example: '',
  },
  CORE_URL: {
    schema: z.string().url().default('http://core:8080'),
    group: 'edge',
    description: 'Endereço interno do processo core (o gateway verifica a saúde dele)',
    example: 'http://core:8080',
  },
  RATE_LIMIT_MAX: {
    schema: z.coerce.number().int().min(1).default(300),
    group: 'edge',
    description: 'Requisições por janela e por IP no gateway (rate limit fino, além da regra da Cloudflare)',
    example: '300',
  },
  RATE_LIMIT_WINDOW_SECONDS: {
    schema: z.coerce.number().int().min(1).default(60),
    group: 'edge',
    description: 'Janela do rate limit do gateway, em segundos',
    example: '60',
  },
  ALERTMANAGER_WEBHOOK_TOKEN: {
    schema: z.string().min(24).optional(),
    group: 'observability',
    description: 'Token do webhook do Alertmanager para o registro de incidentes (core)',
    secret: true,
  },
  CF_ACCESS_TEAM_DOMAIN: {
    schema: z.string().regex(/^[a-z0-9-]+\.cloudflareaccess\.com$/).optional(),
    group: 'edge',
    description: 'Time do Cloudflare Access que assina o JWT da API de operação /v1/admin (spec 002, R12). Vazio só em local/test',
    example: 'koovela.cloudflareaccess.com',
  },
  CF_ACCESS_ADMIN_AUD: {
    schema: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    group: 'edge',
    description: 'AUD da aplicação de operação no Cloudflare Access (política com MFA e grupo SRE; REQ-TEN-052)',
  },
  CF_ACCESS_SRE_GROUP: {
    schema: z.string().min(1).optional(),
    group: 'edge',
    description: 'Grupo exigido na claim groups do JWT do Access, além da política da aplicação (opcional)',
  },
  // --- identity (spec 003) ---
  JWT_SIGNING_KEY_REF: {
    schema: z.string().min(1).optional(),
    group: 'process',
    description: 'Chave privada Ed25519 dos JWT (PKCS8 PEM em base64), vinda do OCI Vault como Docker secret (spec 003, R5)',
    secret: true,
  },
  JWT_KID: {
    schema: z.string().regex(/^[a-z0-9-]{1,32}$/).default('k1'),
    group: 'process',
    description: 'Identificador da chave de assinatura dos JWT em uso (rotação: JWKS publica a atual e a anterior)',
    example: 'k1',
  },
  CRYPTO_KEK_REF: {
    schema: z.string().regex(/^[A-Za-z0-9+/_-]{43}=?$/, "32 bytes em base64").optional(),
    group: 'process',
    description: 'Chave mestra (KEK) da cifra por campo, do OCI Vault como Docker secret (spec 003, R9)',
    secret: true,
  },
  CRYPTO_KEK_LOCAL: {
    schema: z.string().regex(/^[A-Za-z0-9+/_-]{43}=?$/, "32 bytes em base64").optional(),
    group: 'process',
    description: 'KEK local, só em local e CI (nunca no dev ou em produção)',
    secret: true,
  },
  HMAC_KEY_PHONE: { schema: z.string().regex(/^[A-Za-z0-9+/_-]{43}=?$/, "32 bytes em base64").optional(), group: 'process', description: 'Chave do HMAC de busca do celular (E.164)', secret: true },
  HMAC_KEY_EMAIL: { schema: z.string().regex(/^[A-Za-z0-9+/_-]{43}=?$/, "32 bytes em base64").optional(), group: 'process', description: 'Chave do HMAC de busca do e-mail normalizado', secret: true },
  HMAC_KEY_CPF: { schema: z.string().regex(/^[A-Za-z0-9+/_-]{43}=?$/, "32 bytes em base64").optional(), group: 'process', description: 'Chave do HMAC de busca do CPF', secret: true },
  HMAC_KEY_OTP: { schema: z.string().regex(/^[A-Za-z0-9+/_-]{43}=?$/, "32 bytes em base64").optional(), group: 'process', description: 'Chave do HMAC dos códigos OTP', secret: true },
  TURNSTILE_SECRET: {
    schema: z.string().min(1).optional(),
    group: 'edge',
    description: 'Segredo do Cloudflare Turnstile (anti-robô do OTP a partir do 2º pedido)',
    secret: true,
  },
  HIBP_ENABLED: {
    schema: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
    group: 'process',
    description: 'Confere senhas da equipe na API de range do Have I Been Pwned (k-anonimato); false usa só a lista local',
    example: 'true',
  },
  SMS_PRIMARY: {
    schema: z.enum(['fake', 'generic-http']).default('fake'),
    group: 'queue_cache',
    description: 'Provedor primário de SMS do OTP (fake em local, CI e dev sintético)',
    example: 'fake',
  },
  SMS_FALLBACK: {
    schema: z.enum(['fake', 'generic-http']).optional(),
    group: 'queue_cache',
    description: 'Provedor alternativo de SMS (failover)',
  },
  SMS_HTTP_URL: {
    schema: z.string().url().optional(),
    group: 'queue_cache',
    description: 'Endpoint do provedor de SMS generic-http (POST { to, body, ref })',
  },
  SMS_WEBHOOK_SECRET: {
    schema: z.string().min(16).optional(),
    group: 'queue_cache',
    description: 'Segredo do webhook de status de entrega do SMS (X-Koovela-Webhook-Secret)',
    secret: true,
  },
  OTP_SMS_DAILY_BUDGET_CENTS: {
    schema: z.string().regex(/^\d+$/, 'centavos (inteiro)').default('5000'),
    group: 'queue_cache',
    description: 'Teto diário de gasto com SMS de OTP, em centavos (REQ-IDN-013). Valor inicial até o back-office (spec 021) assumir o ajuste',
    example: '5000',
  },
  OTP_SMS_UNIT_COST_CENTS: {
    schema: z.string().regex(/^\d+$/, 'centavos (inteiro)').default('10'),
    group: 'queue_cache',
    description: 'Custo de um SMS de OTP, em centavos, para estimar o gasto diário (REQ-IDN-013)',
    example: '10',
  },
  SMS_HTTP_TOKEN: {
    schema: z.string().min(1).optional(),
    group: 'queue_cache',
    description: 'Credencial do provedor de SMS generic-http',
    secret: true,
  },
  RESEND_API_KEY: {
    schema: z.string().min(1).optional(),
    group: 'queue_cache',
    description: 'Chave da API do Resend (e-mail transacional no dev e em produção)',
    secret: true,
  },
  EMAIL_PROVIDER: {
    schema: z.enum(['resend', 'mailpit', 'fake']).default('fake'),
    group: 'queue_cache',
    description: 'Envio de e-mail transacional: resend (dev e produção), mailpit (local) ou fake (CI)',
    example: 'mailpit',
  },
  VAPID_PUBLIC_KEY: {
    schema: z.string().min(1).optional(),
    group: 'queue_cache',
    description: 'Chave pública VAPID para Web Push (spec 011)',
    example: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
  },
  VAPID_PRIVATE_KEY: {
    schema: z.string().min(1).optional(),
    group: 'queue_cache',
    description: 'Chave privada VAPID para Web Push (spec 011)',
    secret: true,
  },
  EXPO_ACCESS_TOKEN: {
    schema: z.string().min(1).optional(),
    group: 'queue_cache',
    description: 'Token de acesso do Expo Push (spec 011)',
    secret: true,
  },
  EXPO_PUBLIC_EAS_PROJECT_ID: {
    schema: z.uuid().optional(),
    group: 'queue_cache',
    description: 'Projeto do app no Expo, que emite os tokens de push; lido no build do app (spec 011)',
  },
  WHATSAPP_TOKEN: {
    schema: z.string().min(1).optional(),
    group: 'queue_cache',
    description: 'Token da Cloud API do WhatsApp (spec 011)',
    secret: true,
  },
  MANAGE_LINK_BASE_URL: {
    schema: z.string().url().default('https://koovela.com/a'),
    group: 'process',
    description: 'URL base do link de gestão de agendamento sem login (spec 011)',
    example: 'https://koovela.com/a',
  },
  GATEWAY_SERVICE_TOKEN: {
    schema: z.string().min(32).optional(),
    group: 'process',
    description: 'Credencial do gateway para o core: só com ela o core aceita o ator (X-Koovela-Actor) resolvido na borda (spec 003)',
    secret: true,
  },
  IDENTITY_SERVICE_TOKEN: {
    schema: z.string().min(32).optional(),
    group: 'process',
    description: 'Credencial de serviço da API interna /v1/internal/identity (pré-cadastro de consumidor pela spec 009). Sem ela, a API recusa tudo',
    secret: true,
  },
  TENANCY_SERVICE_TOKEN: {
    schema: z.string().min(32).optional(),
    group: 'process',
    description: 'Credencial de serviço da API interna /v1/internal/tenancy (perfil SRE nesta spec; spec 002, R12). Sem ela, a API recusa tudo',
    secret: true,
  },
  CATALOG_SERVICE_TOKEN: {
    schema: z.string().min(32).optional(),
    group: 'process',
    description: 'Credencial de serviço da API interna /v1/internal/catalog (specs 008, 009 e 012; spec 006). Sem ela, a API recusa tudo',
    secret: true,
  },
  WORKFORCE_SERVICE_TOKEN: {
    schema: z.string().min(32).optional(),
    group: 'process',
    description: 'Credencial de serviço da API interna /v1/internal/workforce (specs 008, 009, 012 e 018; spec 007). Sem ela, a API recusa tudo',
    secret: true,
  },
  SCHEDULING_SERVICE_TOKEN: {
    schema: z.string().min(32).optional(),
    group: 'process',
    description: 'Credencial de serviço da API interna /v1/internal/scheduling (specs 009, 013, 014, 026, 030, 034 e 035; spec 008). Sem ela, a API recusa tudo',
    secret: true,
  },
  ENGAGEMENT_SERVICE_TOKEN: {
    schema: z.string().min(32).optional(),
    group: 'process',
    description: 'Credencial de serviço da API interna /v1/internal/ratings (spec 016: notas para a busca da 024). Sem ela, a API recusa tudo',
    secret: true,
  },
  PAYMENTS_SERVICE_TOKEN: {
    schema: z.string().min(32).optional(),
    group: 'process',
    description: 'Credencial de serviço da API interna /v1/internal/payments (spec 012: saldos de sessões para a 009). Sem ela, a API recusa tudo',
    secret: true,
  },
  // --- backoffice: trilha de auditoria e flags (spec 004) ---
  AUDIT_SEAL_ENDPOINT: {
    schema: z.url().optional(),
    group: 'process',
    description: 'Endpoint S3 do armazenamento fora da OCI com bucket lock (Cloudflare R2; em dev, versitygw) para selos e exportações da trilha',
    example: 'http://audit-s3:7070',
  },
  AUDIT_SEAL_BUCKET: {
    schema: z.string().min(3).default('koovela-audit-seals'),
    group: 'process',
    description: 'Bucket dos selos diários da cadeia de auditoria, com object lock de 5 anos (REQ-AUD-012)',
  },
  AUDIT_EXPORT_BUCKET: {
    schema: z.string().min(3).default('koovela-audit-exports'),
    group: 'process',
    description: 'Bucket das exportações da trilha, separado dos selos, com ciclo de vida que apaga em 24 h (REQ-AUD-025)',
  },
  AUDIT_SEAL_KEY_ID: {
    schema: z.string().min(1).optional(),
    group: 'process',
    description: 'Chave de acesso S3 do armazenamento dos selos e exportações',
    secret: true,
  },
  AUDIT_SEAL_SECRET: {
    schema: z.string().min(1).optional(),
    group: 'process',
    description: 'Segredo da chave de acesso S3 do armazenamento dos selos e exportações',
    secret: true,
  },
  // spec 005: endereço, mapa, mídia e CDN (research R5/R6/R10), todos gratuitos (R$ 0).
  BRASILAPI_BASE_URL: {
    schema: z.url().default('https://brasilapi.com.br'),
    group: 'process',
    description: 'API pública da BrasilAPI (CEP e CNPJ) usada no onboarding (spec 005)',
    example: 'https://brasilapi.com.br',
  },
  NOMINATIM_BASE_URL: {
    schema: z.url().default('https://nominatim.openstreetmap.org'),
    group: 'process',
    description: 'Geocodificação pelo Nominatim (OpenStreetMap), com cache e no máximo 1 requisição por segundo (spec 005, R6)',
    example: 'https://nominatim.openstreetmap.org',
  },
  NOMINATIM_USER_AGENT: {
    schema: z.string().min(3).default('Koovela/1.0'),
    group: 'process',
    description: 'User-Agent genérico enviado ao Nominatim (sem dado de pessoa)',
    example: 'Koovela/1.0',
  },
  CLOUDFLARE_PURGE_TOKEN: {
    schema: z.string().min(1).optional(),
    group: 'process',
    description: 'Token da API da Cloudflare só com permissão de purge de cache, para a página pública (spec 005, R5); sem ele o purge é ignorado',
    secret: true,
  },
  CLOUDFLARE_ZONE_ID: {
    schema: z.string().min(1).optional(),
    group: 'process',
    description: 'Zona da Cloudflare do koovela.com, para o purge da página pública',
  },
  CDN_BASE_URL: {
    schema: z.url().default('https://cdn.koovela.com'),
    group: 'process',
    description: 'Base pública das imagens enviadas pelo painel (R2 com domínio próprio; em dev, o versitygw)',
    example: 'http://localhost:7070/koovela-media',
  },
  MEDIA_MAX_BYTES: {
    schema: z.coerce.number().int().min(100_000).max(20_000_000).default(5_000_000),
    group: 'process',
    description: 'Tamanho máximo de imagem enviada pelo painel (logo, capa, fotos; spec 005, REQ-NEG-056)',
  },
  MEDIA_S3_ENDPOINT: {
    schema: z.url().optional(),
    group: 'process',
    description: 'Endpoint S3 do armazenamento das imagens públicas (Cloudflare R2; em dev, o versitygw)',
    example: 'http://audit-s3:7070',
  },
  MEDIA_BUCKET: {
    schema: z.string().min(3).default('koovela-media'),
    group: 'process',
    description: 'Bucket das imagens públicas servidas por cdn.koovela.com',
  },
  MEDIA_S3_KEY_ID: {
    schema: z.string().min(1).optional(),
    group: 'process',
    description: 'Chave de acesso S3 do bucket de imagens públicas',
    secret: true,
  },
  MEDIA_S3_SECRET: {
    schema: z.string().min(1).optional(),
    group: 'process',
    description: 'Segredo da chave de acesso S3 do bucket de imagens públicas',
    secret: true,
  },
  AUDIT_SYNC_QUERY_MAX_DAYS: {
    schema: z.coerce.number().int().min(1).max(366).default(90),
    group: 'process',
    description: 'Maior intervalo (em dias) pesquisado de forma síncrona na trilha; acima disso, consulta assíncrona (REQ-AUD-022)',
  },
  FLAGS_POLL_MS: {
    schema: z.coerce.number().int().min(1000).max(60000).default(30000),
    group: 'process',
    description: 'Intervalo do polling do snapshot de flags no Redis pelos serviços (REQ-FLG-005: propagação ≤ 60 s)',
  },
  KOOVELA_API_INTERNAL_URL: {
    schema: z.url().optional(),
    group: 'process',
    description: 'URL interna do gateway para o SSR do consumer-web (spec 005, W04/W07)',
  },
  CORS_ALLOWED_ORIGINS: {
    schema: csv,
    group: 'edge',
    description: 'Origens canônicas aceitas pelo CORS do gateway, separadas por vírgula',
    example: 'http://koovela.localhost,http://app.koovela.localhost,http://painel.koovela.localhost,http://admin.koovela.localhost',
  },
  PSP_PROVIDER: {
    schema: z.enum(['fake', 'sandbox']).default('fake'),
    group: 'payments',
    description: 'Adaptador do PSP (fake para testes/dev sem conta comercial; sandbox após escolha do PSP)',
    example: 'fake',
  },
  PSP_API_KEY: {
    schema: z.string().min(1).optional(),
    group: 'payments',
    description: 'Chave de API do PSP (obrigatória fora de fake)',
    secret: true,
  },
  PSP_WEBHOOK_SECRET: {
    schema: z.string().min(1).optional(),
    group: 'payments',
    description: 'Segredo de assinatura de webhooks do PSP',
    secret: true,
  },
  PSP_KOOVELA_RECIPIENT_REF: {
    schema: z.string().min(1).optional(),
    group: 'payments',
    description: 'Identificador do recebedor da Koovela no PSP para o split das taxas',
    example: 'koovela_platform',
  },
} as const satisfies Record<string, KeySpec>;

export type KeyName = keyof typeof keys;
export type Config = { [K in KeyName]: z.output<(typeof keys)[K]['schema']> };
