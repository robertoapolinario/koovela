import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * Valores só para o ambiente local. Nunca vão para o dev ou a produção (lá os segredos vêm do
 * OCI Vault como Docker secrets — REQ-FND-081).
 */
export function localDefaults(): Record<string, string> {
  const pw = () => randomBytes(18).toString('base64url');
  return {
    RABBITMQ_URL: 'amqp://koovela:koovela-dev@rabbitmq:5672',
    REDIS_URL: 'redis://redis:6379',
    MYSQL_MIGRATOR_PASSWORD: pw(),
    MYSQL_PASSWORD_PLATFORM: pw(),
    MYSQL_PASSWORD_GATEWAY: pw(),
    MYSQL_PASSWORD_TENANCY: pw(),
    TENANCY_SERVICE_TOKEN: randomBytes(32).toString('base64url'),
    IDENTITY_SERVICE_TOKEN: randomBytes(32).toString('base64url'),
    GATEWAY_SERVICE_TOKEN: randomBytes(32).toString('base64url'),
    // specs 006 a 012: sem elas, um domínio não lê o outro e a notificação nunca sai
    CATALOG_SERVICE_TOKEN: randomBytes(32).toString('base64url'),
    WORKFORCE_SERVICE_TOKEN: randomBytes(32).toString('base64url'),
    SCHEDULING_SERVICE_TOKEN: randomBytes(32).toString('base64url'),
    ENGAGEMENT_SERVICE_TOKEN: randomBytes(32).toString('base64url'),
    PAYMENTS_SERVICE_TOKEN: randomBytes(32).toString('base64url'),
    SMS_WEBHOOK_SECRET: randomBytes(24).toString('base64url'),
    // spec 003: chaves só do ambiente local
    MYSQL_PASSWORD_IDENTITY: pw(),
    JWT_SIGNING_KEY_REF: Buffer.from(generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
    CRYPTO_KEK_LOCAL: randomBytes(32).toString('base64'),
    HMAC_KEY_PHONE: randomBytes(32).toString('base64'),
    HMAC_KEY_EMAIL: randomBytes(32).toString('base64'),
    HMAC_KEY_CPF: randomBytes(32).toString('base64'),
    HMAC_KEY_OTP: randomBytes(32).toString('base64'),
    // Segredo de teste oficial do Turnstile: sempre aprova (só local).
    TURNSTILE_SECRET: '1x0000000000000000000000000000000AA',
    // spec 004: banco do backoffice e o S3 local (versitygw) dos selos e exportações da trilha
    MYSQL_PASSWORD_BACKOFFICE: pw(),
    // specs 006 a 008: bancos do catálogo, da equipe e da agenda
    MYSQL_PASSWORD_CATALOG: pw(),
    MYSQL_PASSWORD_WORKFORCE: pw(),
    MYSQL_PASSWORD_SCHEDULING: pw(),
    // specs 011 e 012: bancos das notificações e de pagamentos
    MYSQL_PASSWORD_NOTIFICATION: pw(),
    MYSQL_PASSWORD_PAYMENTS: pw(),
    // spec 016: banco das avaliações
    MYSQL_PASSWORD_ENGAGEMENT: pw(),
    AUDIT_SEAL_KEY_ID: 'koovela-dev',
    AUDIT_SEAL_SECRET: 'koovela-dev-audit-secret',
  };
}

/** Cria o `.env` a partir do `.env.example`, preenchendo os segredos locais vazios. */
export function ensureEnv(examplePath: string, envPath: string): { created: boolean; filled: string[] } {
  const example = readFileSync(examplePath, 'utf8');
  const current = existsSync(envPath) ? readFileSync(envPath, 'utf8') : example;
  const defaults = localDefaults();
  const filled: string[] = [];
  const present = new Set(current.split('\n').map((l) => l.split('=')[0]));
  let out = current
    .split('\n')
    .map((line) => {
      const m = /^([A-Z0-9_]+)=$/.exec(line);
      const key = m?.[1];
      if (key && defaults[key]) {
        filled.push(key);
        return `${key}=${defaults[key]}`;
      }
      return line;
    })
    .join('\n');
  // chaves novas do .env.example que ainda não estão no .env
  for (const line of example.split('\n')) {
    const key = /^([A-Z0-9_]+)=/.exec(line)?.[1];
    if (key && !present.has(key)) {
      const value = defaults[key] ?? line.slice(key.length + 1);
      out += `\n${key}=${value}`;
      filled.push(key);
    }
  }
  writeFileSync(envPath, out.endsWith('\n') ? out : `${out}\n`, { mode: 0o600 });
  return { created: !existsSync(envPath), filled };
}
