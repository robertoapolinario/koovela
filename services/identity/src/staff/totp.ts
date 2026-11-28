import { generateSecret, generateURI, verify } from 'otplib';

/**
 * TOTP da equipe (spec 003, T052; research R4): RFC 6238, 30 s, 6 dígitos, janela ±1 passo, e o
 * mesmo passo nunca vale duas vezes (`staff_account.mfa_totp_last_step`). O segredo fica cifrado.
 */
export const TOTP_PERIOD = 30;

export const newTotpSecret = (): string => generateSecret({ length: 20 });

export const totpUri = (secret: string, label: string): string => generateURI({ issuer: 'Koovela', label, secret });

/** Passo aceito (para guardar) ou `undefined`. */
export async function verifyTotp(secret: string, code: string, opts: { readonly now?: Date; readonly lastStep?: number | null } = {}): Promise<number | undefined> {
  if (!/^\d{6}$/.test(code)) return undefined;
  const epoch = Math.floor((opts.now ?? new Date()).getTime() / 1000);
  const r = await verify({ secret, token: code, epoch, epochTolerance: TOTP_PERIOD });
  if (!r.valid) return undefined;
  const step = Math.floor(epoch / TOTP_PERIOD) + r.delta;
  if (opts.lastStep != null && step <= opts.lastStep) return undefined;
  return step;
}
