#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { defaultTargets, formatSmokeMarkdown, runSmokeSuite, type BrowserCheckInput, type SmokeEnv, type SmokeStaffCredentials } from './smoke-steps.ts';

const execFileAsync = promisify(execFile);
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const HELP = `uso: pnpm ops:smoke [--env local|dev] [opções]

Opções:
  --env local|dev          Ambiente alvo (padrão: local)
  --browser                    Abre W07, W10, /entrar e /appointments no Chromium (Playwright)
  --ssh-db <host>              Host DB para ler OTP fake do Redis via SSH (ex.: ssh-app-dev.koovela.com)
  --staff-email <email>        E-mail da conta staff (ou SMOKE_STAFF_EMAIL)
  --staff-password <senha>     Senha da conta staff (ou SMOKE_STAFF_PASSWORD)
  --staff-totp-secret <b32>    Segredo TOTP Base32 para login sem interação (ou SMOKE_STAFF_TOTP_SECRET)
  --confirm-token <token>      Token do link de confirmação de cadastro staff (ou URL inteira)
  --consumer-phone <e164>      Telefone do consumidor de teste (padrão: +5511999990001)
  --otp-code <6-digitos>       Código OTP manual do consumidor quando não houver leitura automática
  --turnstile-token <token>    Token do Turnstile (padrão: o de teste da Cloudflare; ou SMOKE_TURNSTILE_TOKEN)
  --with-no-show               Registra uma falta de verdade (spec 010); espera cerca de 10 minutos
  --profile <arquivo.json>     Perfil salvo (0600) para reutilizar credenciais entre execuções
  --json <arquivo.json>        Grava relatório JSON completo (sem PII nem segredos)
  --md <arquivo.md>            Grava relatório em Markdown

Variável de ambiente (nunca por argumento, para não ficar no histórico):
  SMOKE_PSP_WEBHOOK_SECRET     Segredo do provedor de pagamento simulado, para aprovar o recebedor sintético (spec 012)
`;

function argOf(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx !== -1 ? args[idx + 1] : undefined;
}

function loadProfile(path: string): Partial<SmokeStaffCredentials> {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as Partial<SmokeStaffCredentials>;
  } catch {
    return {};
  }
}

function saveProfile(path: string, creds: Required<Pick<SmokeStaffCredentials, 'email' | 'password' | 'totpSecret'>>): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(creds, null, 2)}\n`, { mode: 0o600 });
}

function extractToken(raw: string): string {
  const m = /[?&]token=([A-Za-z0-9_-]{20,128})/.exec(raw);
  return m?.[1] ?? raw.trim();
}

async function promptLine(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

async function readMailpitConfirmToken(mailpitUrl: string): Promise<string> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const res = await fetch(`${mailpitUrl}/api/v1/messages`).catch(() => undefined);
    if (res?.ok) {
      const list = (await res.json()) as { messages?: { ID?: string; Subject?: string }[] };
      for (const msg of list.messages ?? []) {
        if (!msg.ID) continue;
        const full = await fetch(`${mailpitUrl}/api/v1/message/${msg.ID}`).catch(() => undefined);
        if (!full?.ok) continue;
        const body = (await full.json()) as { Text?: string; HTML?: string };
        const text = `${body.Text ?? ''}\n${body.HTML ?? ''}`;
        const m = /token=([A-Za-z0-9_-]{20,128})/.exec(text);
        if (m?.[1]) return m[1];
      }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('Timeout aguardando token de confirmação no Mailpit local.');
}

async function readLocalRedisOtp(e164: string): Promise<string> {
  const deadline = Date.now() + 20_000;
  const composeFile = join(ROOT, 'infra/compose/dev.yml');
  while (Date.now() < deadline) {
    const { stdout } = await execFileAsync('docker', ['compose', '-f', composeFile, '--env-file', join(ROOT, '.env'), 'exec', '-T', 'redis', 'redis-cli', '--raw', 'LINDEX', `sms:fake:${e164}`, '0']).catch(() => ({ stdout: '' }));
    const raw = stdout.trim();
    if (raw) {
      const msg = JSON.parse(raw) as { body?: string };
      const code = /\b(\d{6})\b/.exec(msg.body ?? '')?.[1];
      if (code) return code;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('Timeout aguardando OTP fake no Redis local.');
}

export function buildSshRedisOtpCommand(e164: string): string {
  if (!/^\+\d{8,15}$/.test(e164)) throw new Error('Formato E.164 inválido para leitura de OTP.');
  const redisScript = `'redis-cli --no-auth-warning -a "$(cat /run/secrets/redis_password)" --raw LINDEX sms:fake:${e164} 0'`;
  return `if sudo docker inspect koovela-redis-1 >/dev/null 2>&1; then sudo docker exec koovela-redis-1 sh -c ${redisScript}; else sudo docker compose -f /opt/koovela/infra/compose/db-host.yml --env-file /etc/koovela/data.env exec -T redis sh -c ${redisScript}; fi`;
}

async function readSshRedisOtp(host: string, e164: string): Promise<string> {
  const remoteCmd = buildSshRedisOtpCommand(e164);
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const { stdout } = await execFileAsync('ssh', [host, remoteCmd]).catch(() => ({ stdout: '' }));
    const raw = stdout.trim();
    if (raw) {
      const msg = JSON.parse(raw) as { body?: string };
      const code = /\b(\d{6})\b/.exec(msg.body ?? '')?.[1];
      if (code) return code;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Timeout aguardando OTP fake no Redis em ${host}.`);
}

async function runPlaywrightCheck(input: BrowserCheckInput): Promise<{ ok: boolean; detail: string; skipped?: boolean }> {
  const candidate = join(ROOT, 'apps/tenant-web/node_modules/@playwright/test/index.mjs');
  let pw: { chromium: { launch: (opts: Record<string, unknown>) => Promise<{ newPage: () => Promise<Record<string, unknown>>; close: () => Promise<void> }> } } | undefined;
  try {
    const modPath = existsSync(candidate) ? pathToFileURL(candidate).href : '@playwright/test';
    pw = (await import(modPath)) as typeof pw;
  } catch {
    return { ok: true, skipped: true, detail: 'Playwright indisponível neste ambiente' };
  }
  if (!pw?.chromium) return { ok: true, skipped: true, detail: 'Chromium do Playwright não encontrado' };

  // O mapa do endereço precisa de WebGL2; sem placa de vídeo (CI, nuvem), só a renderização por software o oferece.
  const browser = await pw.chromium.launch({ args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--no-sandbox'] });
  try {
    const checks: { url: string; screen?: string }[] = [
      { url: `${input.targets.publicUrl}/${input.slug}`, screen: 'W07' },
      { url: `${input.targets.publicUrl}/${input.slug}/agendar`, screen: 'W10' },
      { url: `${input.targets.painelUrl}/entrar` },
      { url: `${input.targets.appUrl}/appointments` },
    ];
    for (const c of checks) {
      const page = (await browser.newPage()) as {
        on: (ev: string, cb: (arg: unknown) => void) => void;
        goto: (u: string, opts?: Record<string, unknown>) => Promise<{ status: () => number } | null>;
        locator: (sel: string) => { waitFor: (opts?: Record<string, unknown>) => Promise<void>; textContent: () => Promise<string | null> };
        close: () => Promise<void>;
      };
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e instanceof Error ? e.message : String(e)));
      page.on('response', (res) => {
        const r = res as { status: () => number; url: () => string };
        if (r.status() >= 500) errors.push(`HTTP ${r.status()} em ${r.url()}`);
      });
      const nav = await page.goto(c.url, { waitUntil: 'networkidle', timeout: 25_000 });
      if (!nav || nav.status() >= 500) throw new Error(`${c.url} retornou HTTP ${nav?.status() ?? 0}`);
      if (c.screen) await page.locator(`[data-screen-code="${c.screen}"]`).waitFor({ state: 'visible', timeout: 10_000 });
      const bodyText = (await page.locator('body').textContent()) ?? '';
      if (bodyText.includes('Erro interno')) throw new Error(`${c.url} exibiu Erro interno`);
      if (errors.length > 0) throw new Error(`${c.url}: ${errors.join('; ')}`);
      await page.close();
    }
    return { ok: true, detail: `${checks.length} páginas verificadas no Chromium sem 5xx nem pageerror` };
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(HELP);
    return;
  }

  const rawEnv = argOf(args, '--env') ?? 'local';
  if (rawEnv !== 'local' && rawEnv !== 'dev') {
    console.error('✖ --env deve ser local ou dev');
    process.exit(2);
  }
  const env: SmokeEnv = rawEnv;
  const targets = defaultTargets(env, process.env.KOOVELA_HTTP_PORT ?? '80');
  const profilePath = argOf(args, '--profile') ?? join(homedir(), '.koovela', `smoke-${env}.json`);
  const saved = loadProfile(profilePath);

  const staffEmail = argOf(args, '--staff-email') ?? process.env.SMOKE_STAFF_EMAIL ?? saved.email ?? `smoke+${Date.now()}@koovela.com`;
  const staffPassword = argOf(args, '--staff-password') ?? process.env.SMOKE_STAFF_PASSWORD ?? saved.password ?? `Smoke!${randomPasswordSuffix()}`;
  const staffTotpSecret = argOf(args, '--staff-totp-secret') ?? process.env.SMOKE_STAFF_TOTP_SECRET ?? saved.totpSecret;
  const explicitConfirm = argOf(args, '--confirm-token') ?? process.env.SMOKE_CONFIRM_TOKEN;
  const consumerPhone = argOf(args, '--consumer-phone') ?? process.env.SMOKE_CONSUMER_PHONE ?? '+5511999990001';
  const explicitOtp = argOf(args, '--otp-code') ?? process.env.SMOKE_OTP_CODE;
  const sshDb = argOf(args, '--ssh-db') ?? process.env.SMOKE_SSH_DB;
  const runBrowser = args.includes('--browser');
  const turnstileToken = argOf(args, '--turnstile-token') ?? process.env.SMOKE_TURNSTILE_TOKEN;
  const pspWebhookSecret = process.env.SMOKE_PSP_WEBHOOK_SECRET;

  const report = await runSmokeSuite({
    targets,
    staff: {
      email: staffEmail,
      password: staffPassword,
      ...(staffTotpSecret ? { totpSecret: staffTotpSecret } : {}),
      displayName: 'Smoke Owner',
    },
    consumerPhone,
    withNoShow: args.includes('--with-no-show'),
    ...(turnstileToken ? { turnstileToken } : {}),
    ...(pspWebhookSecret ? { pspWebhookSecret } : {}),
    runBrowser,
    ...(runBrowser ? { checkBrowser: runPlaywrightCheck } : {}),
    onStaffBootstrapped: (creds) => {
      saveProfile(profilePath, creds);
      console.log(`• perfil smoke salvo (0600) em ${profilePath}`);
    },
    readConfirmToken: async () => {
      if (explicitConfirm) return extractToken(explicitConfirm);
      if (env === 'local' && targets.mailpitUrl) return readMailpitConfirmToken(targets.mailpitUrl);
      if (process.stdin.isTTY) {
        const pasted = await promptLine('Cole o token ou link completo de confirmação recebido por e-mail: ');
        return extractToken(pasted);
      }
      throw new Error('Informe --confirm-token (ou --staff-totp-secret / perfil salvo) em modo não-interativo.');
    },
    readOtpCode: async (phone) => {
      if (explicitOtp) return explicitOtp;
      if (sshDb) return readSshRedisOtp(sshDb, phone);
      if (env === 'local') return readLocalRedisOtp(phone);
      if (process.stdin.isTTY) return promptLine('Informe o código OTP de 6 dígitos (ex.: Redis sms:fake): ');
      throw new Error('Informe --otp-code ou --ssh-db <host> para ler o OTP fake no dev.');
    },
  });

  for (const s of report.steps) {
    const icon = s.status === 'pass' ? '✔' : s.status === 'skip' ? '-' : '✖';
    console.log(`${icon} [${s.spec}] ${s.name.padEnd(32)} ${String(s.durationMs).padStart(5)} ms  ${s.detail}`);
  }
  console.log(`\n${report.ok ? '✔' : '✖'} ops:smoke (${report.env}) · correlation_id=${report.correlationId} · ${report.durationMs} ms`);

  const jsonOut = argOf(args, '--json');
  if (jsonOut) writeFileSync(jsonOut, `${JSON.stringify(report, null, 2)}\n`);
  const mdOut = argOf(args, '--md');
  if (mdOut) writeFileSync(mdOut, formatSmokeMarkdown(report));

  if (!report.ok) process.exit(1);
}

function randomPasswordSuffix(): string {
  return `${Math.random().toString(36).slice(2, 10)}A9!`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main();
}
