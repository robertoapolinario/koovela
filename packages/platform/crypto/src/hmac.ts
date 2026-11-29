import { createHmac } from 'node:crypto';

/**
 * HMAC de busca (spec 003, research R9; REQ-IDN-004): HMAC-SHA256 do valor normalizado, com uma
 * chave por tipo de campo (celular, e-mail, CPF, código OTP). Determinístico para permitir índice
 * único e busca sem guardar o valor em claro.
 */
export type HmacKind = 'phone' | 'email' | 'cpf' | 'otp';
export type HmacKeys = Readonly<Record<HmacKind, Buffer>>;

export function hmacKeys(keys: Record<HmacKind, Buffer>): HmacKeys {
  for (const [k, v] of Object.entries(keys)) if (v.length < 32) throw new Error(`chave HMAC de ${k} curta demais`);
  return keys;
}

/** As chaves da configuração (`HMAC_KEY_PHONE`, `HMAC_KEY_EMAIL`, `HMAC_KEY_CPF`, `HMAC_KEY_OTP`, base64). */
export function hmacKeysFrom(cfg: Readonly<Record<'HMAC_KEY_PHONE' | 'HMAC_KEY_EMAIL' | 'HMAC_KEY_CPF' | 'HMAC_KEY_OTP', string | undefined>>): HmacKeys {
  const get = (k: keyof typeof cfg) => {
    const v = cfg[k];
    if (!v) throw new Error(`${k} ausente`);
    return Buffer.from(v, 'base64');
  };
  return hmacKeys({ phone: get('HMAC_KEY_PHONE'), email: get('HMAC_KEY_EMAIL'), cpf: get('HMAC_KEY_CPF'), otp: get('HMAC_KEY_OTP') });
}

/** 32 bytes (para `BINARY(32)`). */
export const hmacOf = (keys: HmacKeys, kind: HmacKind, normalized: string): Buffer => createHmac('sha256', keys[kind]).update(`${kind}:${normalized}`, 'utf8').digest();
