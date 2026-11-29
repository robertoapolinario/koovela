/**
 * Regras de tela do OTP do consumidor (spec 003, T031), iguais no app e na web:
 * máscara do celular, celular parcialmente oculto e o intervalo de reenvio.
 */
export const RESEND_SECONDS = 60;
export const OTP_LENGTH = 6;
export const SUPPORT_POLL_MS = 15_000;

const digitsOf = (s: string) => s.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '').slice(0, 11);

/** "11987654321" → "(11) 98765-4321" enquanto digita. */
export function maskPhone(input: string): string {
  const d = digitsOf(input);
  if (d.length <= 2) return d.length ? `(${d}` : '';
  if (d.length <= 7) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

/** E.164 para a API, ou `undefined` se não for celular com DDD (11 dígitos começando em 9). */
export function toE164(input: string): string | undefined {
  const d = digitsOf(input);
  return /^[1-9]{2}9\d{8}$/.test(d) ? `+55${d}` : undefined;
}

/** "(11) 9••••-4321" para confirmar o destino do SMS sem mostrar o número inteiro. */
export function hidePhone(input: string): string {
  const d = digitsOf(input);
  return d.length === 11 ? `(${d.slice(0, 2)}) ${d[2]}••••-${d.slice(7)}` : '';
}

/** "0:42". */
export const formatCountdown = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
