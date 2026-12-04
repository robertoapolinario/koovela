import { createHash } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { AppError } from '@koovela/platform-errors';
// SHA-1 (maiúsculo) das senhas com 12+ caracteres da lista NCSC das 100 mil mais usadas (SecLists),
// em minúsculas. Fallback quando a API de range do HIBP falha (research R4). Senhas menores já são recusadas.
import commonPasswords from './common-passwords.sha1.json' with { type: 'json' };

/**
 * Senha da equipe (spec 003, T051; research R4; REQ-IDN-020):
 *   - argon2id com os parâmetros OWASP (19 MiB, 2 iterações, paralelismo 1);
 *   - mínimo 12 caracteres (e no máximo 128, para limitar o custo do hash);
 *   - recusada se constar em vazamentos: API de range do Have I Been Pwned (k-anonimato, só os 5
 *     primeiros caracteres do SHA-1 saem); se a API falhar, a lista local das mais usadas.
 */
const ARGON2 = { memoryCost: 19_456, timeCost: 2, parallelism: 1, algorithm: 2 /* Argon2id */ } as const;
export const MIN_PASSWORD = 12;
export const MAX_PASSWORD = 128;

export const hashSecret = (plain: string): Promise<string> => hash(plain, ARGON2);
export const verifySecret = async (stored: string, plain: string): Promise<boolean> => {
  try {
    return await verify(stored, plain);
  } catch {
    return false;
  }
};

let local: Set<string> | undefined;
function localList(): Set<string> {
  local ??= new Set(commonPasswords);
  return local;
}

const sha1 = (s: string) => createHash('sha1').update(s, 'utf8').digest('hex').toUpperCase();

export type BreachCheck = (password: string) => Promise<boolean>;

/** HIBP range com fallback local (lista das mais usadas, comparada também em minúsculas). */
export function hibpCheck(opts: { readonly enabled: boolean; readonly fetch?: typeof fetch; readonly timeoutMs?: number } = { enabled: true }): BreachCheck {
  const f = opts.fetch ?? fetch;
  return async (password) => {
    const full = sha1(password);
    const fallback = () => localList().has(full) || localList().has(sha1(password.toLowerCase()));
    if (!opts.enabled) return fallback();
    try {
      const res = await f(`https://api.pwnedpasswords.com/range/${full.slice(0, 5)}`, { headers: { 'add-padding': 'true' }, signal: AbortSignal.timeout(opts.timeoutMs ?? 2000) });
      if (!res.ok) return fallback();
      const suffix = full.slice(5);
      return (await res.text()).split('\n').some((line) => {
        const [s, count] = line.trim().split(':');
        return s === suffix && Number(count) > 0;
      });
    } catch {
      return fallback();
    }
  };
}

export async function assertStrongPassword(password: string, breached: BreachCheck): Promise<void> {
  if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) throw new AppError('identity.password_weak', 422);
  if (await breached(password)) throw new AppError('identity.password_breached', 422);
}
