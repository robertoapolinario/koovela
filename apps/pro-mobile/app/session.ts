import * as SecureStore from 'expo-secure-store';
import { refreshSession } from '@koovela/sdk/identity';

/**
 * Sessão do app do colaborador (spec 003, T057; research R5): refresh no `expo-secure-store`
 * (Keychain/Keystore), access (15 min) só em memória, renovado pelo refresh quando vence.
 */
const REFRESH_KEY = 'koovela.pro.refresh';
/** Avisa quando a sessão começa ou termina neste aparelho; a renovação do access não repete o aviso. */
type SessionListener = (active: boolean) => void;
let listener: SessionListener | undefined;
let active = false;
export function onSession(fn: SessionListener): () => void {
  listener = fn;
  if (active) fn(true);
  return () => {
    listener = undefined;
  };
}
function setActive(next: boolean): void {
  if (next === active) return;
  active = next;
  listener?.(next);
}

let access: { token: string; expiresAt: number } | undefined;
let refreshing: Promise<string | undefined> | undefined;

export async function saveSession(s: { readonly access_token?: string | undefined; readonly refresh_token?: string | undefined; readonly expires_in?: number | undefined }): Promise<void> {
  if (s.refresh_token) await SecureStore.setItemAsync(REFRESH_KEY, s.refresh_token, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
  if (s.access_token) access = { token: s.access_token, expiresAt: Date.now() + (s.expires_in ?? 900) * 1000 };
  if (s.access_token) setActive(true);
}

export async function clearSession(): Promise<void> {
  access = undefined;
  setActive(false);
  await SecureStore.deleteItemAsync(REFRESH_KEY);
}

/** Access válido para o SDK; durante o próprio refresh devolve `undefined` (rota pública). */
export async function ensureAccess(): Promise<string | undefined> {
  if (access && access.expiresAt > Date.now()) return access.token;
  if (refreshing) return undefined;
  refreshing = (async () => {
    const rt = await SecureStore.getItemAsync(REFRESH_KEY);
    if (!rt) return undefined;
    const r = await refreshSession({ refresh_token: rt });
    if (r.status !== 200) {
      await clearSession();
      return undefined;
    }
    await saveSession(r.data);
    return r.data.access_token;
  })();
  try {
    return await refreshing;
  } finally {
    refreshing = undefined;
  }
}
