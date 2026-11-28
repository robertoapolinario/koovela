import * as SecureStore from 'expo-secure-store';

/**
 * Sessão do app do consumidor (spec 003, T031; research R5): o refresh fica no `expo-secure-store`
 * (Keychain/Keystore); o access (15 min) só em memória.
 */
const REFRESH_KEY = 'koovela.refresh';
let access: { token: string; expiresAt: number } | undefined;

export async function saveSession(s: { readonly access_token?: string | undefined; readonly refresh_token?: string | undefined; readonly expires_in?: number | undefined }): Promise<void> {
  if (s.refresh_token) await SecureStore.setItemAsync(REFRESH_KEY, s.refresh_token, { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
  if (s.access_token) access = { token: s.access_token, expiresAt: Date.now() + (s.expires_in ?? 900) * 1000 };
}

export const accessToken = (): string | undefined => (access && access.expiresAt > Date.now() ? access.token : undefined);
export const refreshToken = (): Promise<string | null> => SecureStore.getItemAsync(REFRESH_KEY);

export async function clearSession(): Promise<void> {
  access = undefined;
  await SecureStore.deleteItemAsync(REFRESH_KEY);
}
