import { apiBaseFromHost } from '@koovela/sdk';

export interface RegisterDeviceInput {
  /** Token de push do Expo deste aparelho. */
  token: string;
}

/**
 * T023 (spec 011, REQ-NOT-003): registra o token de push do aparelho em POST /v1/consumer/devices.
 */
export async function registerConsumerPushDevice(
  input: RegisterDeviceInput,
  accessToken?: string,
): Promise<boolean> {
  try {
    const base = apiBaseFromHost('app.koovela.com', 'https:');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const res = await fetch(`${base}/v1/consumer/devices`, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: JSON.stringify({ channel: 'push', token: input.token }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
