const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/**
 * Sufixo do token do tokenizador sandbox (T010 aberta). Só letras: com dígitos, o sorteio pode repetir
 * o CVV digitado, e o token pareceria carregar dado do cartão (REQ-PAG-003).
 */
export function randomTokenSuffix(length = 12): string {
  return Array.from({ length }, () => LETTERS.charAt(Math.floor(Math.random() * LETTERS.length))).join('');
}
