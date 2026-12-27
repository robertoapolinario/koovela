/** Dados pessoais num texto livre: celular ou telefone, e-mail, CPF e endereço (REQ-AVA-031). Sem serviço externo. */

const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>(),;]+/gu;
/** Com DDD, ou celular de 9 dígitos sem ele. Aceita +55, parênteses, espaço, ponto e hífen. */
const PHONE = /(?<!\d)(?:\+?55[\s.-]*)?(?:\(?\d{2}\)?[\s.-]*)?(?:9[\s.-]*\d{4}|[2-5]\d{3})[\s.-]*\d{4}(?!\d)/gu;
const CPF = /(?<!\d)\d{3}[\s.]?\d{3}[\s.]?\d{3}[\s.-]?\d{2}(?!\d)/gu;
const CEP = /(?<!\d)\d{5}-\d{3}(?!\d)/gu;
/** Logradouro com número: "Rua das Flores, 123". Só o nome da rua, sem número, não identifica ninguém. */
const STREET = /(?<!\p{L})(?:rua|avenida|av|alameda|travessa|rodovia|estrada|praça|largo)\.?\s+[\p{L}\d][\p{L}\d\s.'ªº]{1,60}?,?\s*(?:n[ºo°.]?\s*)?\d{1,5}(?!\d|\s*(?:min|h\b|hora|vez|real|reais))/giu;

export function isCpf(text: string): boolean {
  const d = text.replace(/\D/gu, '');
  if (d.length !== 11 || /^(\d)\1{10}$/u.test(d)) return false;
  const check = (size: number): number => {
    let sum = 0;
    for (let i = 0; i < size; i += 1) sum += Number(d[i]) * (size + 1 - i);
    return ((sum * 10) % 11) % 10;
  };
  return check(9) === Number(d[9]) && check(10) === Number(d[10]);
}

interface Span {
  readonly start: number;
  readonly end: number;
}

function find(text: string): Span[] {
  const spans: Span[] = [];
  const add = (pattern: RegExp, accept: (match: string) => boolean = () => true): void => {
    for (const m of text.matchAll(pattern)) if (accept(m[0])) spans.push({ start: m.index, end: m.index + m[0].length });
  };
  add(EMAIL);
  add(CPF, isCpf);
  // Oito dígitos sem DDD podem ser valor ou data: só conta com DDD (10 ou mais) ou começando por 9.
  add(PHONE, (m) => {
    const digits = m.replace(/\D/gu, '');
    return digits.length >= 10 || (digits.length === 9 && digits.startsWith('9'));
  });
  add(CEP);
  add(STREET);
  return spans.sort((a, b) => a.start - b.start);
}

export const hasPersonalData = (text: string): boolean => find(text).length > 0;

/** Quantos caracteres do fim de cada dado continuam visíveis, para a moderação reconhecer o que foi retido. */
const TAIL = 2;

/** O mesmo texto com os dados pessoais cobertos: quem modera não precisa deles para decidir (CONST IV). */
export function maskPersonalData(text: string): string {
  // Por unidade UTF-16, como as posições das expressões regulares.
  const out = text.split('');
  for (const { start, end } of find(text)) {
    for (let i = start; i < end - TAIL; i += 1) if (/[\p{L}\d]/u.test(out[i] ?? '')) out[i] = '•';
  }
  return out.join('');
}
