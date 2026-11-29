import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

/** Normalizadores antes da cifra e do HMAC (spec 003, research R2/R9). `undefined` = inválido. */

/** Celular brasileiro em E.164 (só Brasil na v1.0). */
export function normalizePhone(input: string): string | undefined {
  const p = parsePhoneNumberFromString(input, 'BR');
  if (!p || p.country !== 'BR' || !p.isValid()) return undefined;
  const type = p.getType();
  if (type !== 'MOBILE' && type !== 'FIXED_LINE_OR_MOBILE') return undefined;
  return p.number;
}

export function normalizeEmail(input: string): string | undefined {
  const e = input.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 254 ? e : undefined;
}

/** CPF só com dígitos, com dígito verificador válido (REQ-IDN-005). */
export function normalizeCpf(input: string): string | undefined {
  const d = input.replace(/\D/g, '');
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return undefined;
  const check = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return check(9) === Number(d[9]) && check(10) === Number(d[10]) ? d : undefined;
}
