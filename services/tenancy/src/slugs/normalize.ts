/**
 * Slug público (spec 005, T013; research R2; REQ-NEG-040): NFD sem acentos, minúsculas, só
 * `[a-z0-9-]`, 3 a 50 caracteres, sem hífen nas pontas nem repetido; fora dos termos reservados e
 * ofensivos (palavra inteira entre hífens); sem CPF ou celular (sequência de 8+ dígitos; regra de
 * dados pessoais da spec).
 */
export const SLUG_MIN = 3;
export const SLUG_MAX = 50;
export type SlugReason = 'invalid_format' | 'reserved' | 'offensive' | 'taken';

export function normalizeSlug(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-$/, '');
}

export function formatValid(slug: string): boolean {
  return slug.length >= SLUG_MIN && slug.length <= SLUG_MAX && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(slug) && !slug.includes('--') && !/\d{8,}/.test(slug.replace(/-/g, ''));
}

export interface TermLists {
  readonly reserved: ReadonlySet<string>;
  readonly offensive: ReadonlySet<string>;
}

export function slugProblem(slug: string, terms: TermLists): Exclude<SlugReason, 'taken'> | null {
  if (!formatValid(slug)) return 'invalid_format';
  if (terms.reserved.has(slug)) return 'reserved';
  const words = slug.split('-');
  if (words.some((w) => terms.offensive.has(w)) || terms.offensive.has(slug.replace(/-/g, ''))) return 'offensive';
  return null;
}

/** Até `n` alternativas a partir de uma base (com cidade, depois números), na ordem. */
export function candidates(base: string, extras: readonly string[] = [], n = 5): string[] {
  const b = normalizeSlug(base).slice(0, SLUG_MAX - 4) || 'negocio';
  const out = [...extras.map((e) => normalizeSlug(`${b}-${e}`)), ...Array.from({ length: n + 3 }, (_, i) => `${b}-${i + 2}`)];
  return [...new Set(out)].filter((s) => s !== b && formatValid(s));
}
