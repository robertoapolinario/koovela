import type { HoldReason } from '../../db.ts';
import { hasPersonalData } from './personal-data.ts';
import type { ModerationTerms } from './terms.ts';

/** Sem acento, em minúsculas e com um espaço entre as palavras: "Diagnóstico" e "diagnostico" são o mesmo termo. */
export const normalize = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();

const escape = (term: string): string => term.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** Só palavras inteiras: "puta" não retém "disputa". */
function mentions(text: string, terms: readonly string[]): boolean {
  if (terms.length === 0) return false;
  return new RegExp(`(?<![\\p{L}\\d])(?:${terms.map((t) => escape(normalize(t))).join('|')})(?![\\p{L}\\d])`, 'u').test(text);
}

/** Por que a avaliação precisa de moderação antes de aparecer, ou `null` (REQ-AVA-031). A nota nunca é motivo. */
export function screen(comment: string | null, terms: ModerationTerms, health: boolean): HoldReason | null {
  if (!comment) return null;
  const text = normalize(comment);
  if (mentions(text, terms.offensive)) return 'offensive';
  if (hasPersonalData(comment)) return 'personal_data';
  // Em saúde a avaliação é sempre privada: falar do próprio tratamento é esperado (D66).
  return !health && mentions(text, terms.health) ? 'health_terms' : null;
}
