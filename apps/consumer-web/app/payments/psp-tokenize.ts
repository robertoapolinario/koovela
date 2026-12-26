/**
 * Adaptador client-side de tokenização de cartão no PSP (Spec 012, REQ-PAG-003).
 *
 * Enquanto a escolha comercial do PSP (T010) está aberta, usa um tokenizador sandbox local
 * que gera um token opaco no navegador sem nunca enviar PAN, CVV ou validade aos servidores da Koovela.
 */

export interface CardInput {
  readonly number: string;
  readonly holderName: string;
  readonly expiry: string;
  readonly cvv: string;
}

export interface TokenizeCardResult {
  readonly card_token: string;
  readonly brand: string;
  readonly last4: string;
  readonly exp_month: number;
  readonly exp_year: number;
}

export interface CheckoutFlagsState {
  readonly paymentsEnabled: boolean;
  readonly checkoutKill: boolean;
}

/** Determina se o checkout online está disponível conforme `payments.enabled` e `payments.checkout_kill`. */
export function isCheckoutAvailable(flags: CheckoutFlagsState): boolean {
  return flags.paymentsEnabled && flags.checkoutKill;
}

function detectBrand(digits: string): string {
  if (/^4/.test(digits)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(digits)) return 'Mastercard';
  if (/^3[47]/.test(digits)) return 'Amex';
  return 'Elo';
}

function parseExpiry(raw: string): { month: number; year: number } | null {
  const cleaned = raw.replace(/\s+/g, '');
  const match = /^(\d{2})\/(\d{2}|\d{4})$/.exec(cleaned);
  if (!match) return null;
  const month = Number(match[1]);
  const rawYear = Number(match[2]);
  const year = rawYear < 100 ? 2000 + rawYear : rawYear;
  if (month < 1 || month > 12 || year < 2020) return null;
  return { month, year };
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/** Só letras: com dígitos, o sorteio pode repetir o CVV digitado, e o token pareceria carregar dado do cartão. */
function randomTokenSuffix(length = 12): string {
  return Array.from({ length }, () => LETTERS.charAt(Math.floor(Math.random() * LETTERS.length))).join('');
}

/**
 * Tokeniza dados de cartão diretamente no adaptador do PSP (sandbox enquanto T010 está aberta).
 * O retorno contém apenas o token opaco (`card_token`) e metadados não sensíveis (bandeira/last4/validade).
 */
export async function tokenizeCardInPsp(card: CardInput): Promise<TokenizeCardResult> {
  const digits = card.number.replace(/\D+/g, '');
  if (digits.length < 13 || digits.length > 19) {
    throw new Error('payments.invalid_card_number');
  }
  if (card.holderName.trim().length < 2) {
    throw new Error('payments.invalid_card_holder');
  }
  const exp = parseExpiry(card.expiry);
  if (!exp) {
    throw new Error('payments.invalid_card_expiry');
  }
  const cvvDigits = card.cvv.replace(/\D+/g, '');
  if (cvvDigits.length < 3 || cvvDigits.length > 4) {
    throw new Error('payments.invalid_card_cvv');
  }

  const brand = detectBrand(digits);
  const last4 = digits.slice(-4);
  // Cartão determinístico de recusa para ambiente de testes/sandbox (FakePaymentProvider).
  const cardToken = last4 === '0002' ? 'tok_refuse' : `tok_fake_${brand.toLowerCase()}_${last4}_${randomTokenSuffix()}`;

  return {
    card_token: cardToken,
    brand,
    last4,
    exp_month: exp.month,
    exp_year: exp.year,
  };
}
