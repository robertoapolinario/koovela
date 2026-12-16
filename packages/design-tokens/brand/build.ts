import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Logo e símbolo a partir de packages/design-tokens/brand/*.svg (D56, REQ-FND-066): gera dist/brand.ts com os
 * traçados, para os componentes Logo e LogoSymbol do ui-web e do ui-native. As cores não vão para o código:
 * cada parte é pintada com os tokens color.logo.*. O build falha se as versões do SVG divergirem entre si
 * (mesmo desenho em todas) ou se a cor de alguma parte não for a do token correspondente.
 */
const here = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.TOKENS_OUT ?? join(here, '..', 'dist');

export interface SvgPart {
  readonly d: string;
  readonly fill: string;
  readonly evenOdd: boolean;
}

export function parseSvg(svg: string): { viewBox: string; parts: SvgPart[] } {
  const viewBox = /viewBox="([^"]+)"/.exec(svg)?.[1];
  if (!viewBox) throw new Error('SVG sem viewBox');
  const parts = [...svg.matchAll(/<path([^>]*)\/>/g)].map(([, attrs = '']) => {
    const d = /\sd="([^"]+)"/.exec(attrs)?.[1];
    const fill = /\sfill="([^"]+)"/.exec(attrs)?.[1];
    if (!d || !fill) throw new Error('path sem d ou fill');
    return { d, fill: fill.toUpperCase(), evenOdd: /fill-rule="evenodd"/.test(attrs) };
  });
  return { viewBox, parts };
}

const read = (name: string) => parseSvg(readFileSync(join(here, name), 'utf8'));

/** Versões do logo e as cores (tokens) de cada parte: palavra, anel 1 e anel 2. */
export const LOGO_FILES = {
  positive: { file: 'koovela-logo-positivo.svg', colors: ['color.logo.wordmark', 'color.logo.ring-a', 'color.logo.ring-b'] },
  negative: { file: 'koovela-logo-negativo.svg', colors: ['color.logo.on-dark', 'color.logo.on-dark', 'color.logo.ring-b-on-dark'] },
  'mono-dark': { file: 'koovela-logo-mono-escuro.svg', colors: ['color.logo.wordmark', 'color.logo.wordmark', 'color.logo.wordmark'] },
  'mono-light': { file: 'koovela-logo-mono-claro.svg', colors: ['color.text.on-brand', 'color.text.on-brand', 'color.text.on-brand'] },
} as const;

/** Versões do símbolo (os dois anéis). */
export const SYMBOL_FILES = {
  positive: { file: 'koovela-simbolo.svg', colors: ['color.logo.ring-a', 'color.logo.ring-b'] },
  negative: { file: 'koovela-simbolo-negativo.svg', colors: ['color.logo.on-dark', 'color.logo.ring-b-on-dark'] },
} as const;

function sameShape(files: readonly string[]) {
  const [first, ...rest] = files.map((f) => ({ f, ...read(f) }));
  if (!first) throw new Error('nenhum arquivo');
  for (const r of rest) {
    if (r.viewBox !== first.viewBox || r.parts.length !== first.parts.length || r.parts.some((p, i) => p.d !== first.parts[i]?.d)) {
      throw new Error(`${r.f} não tem o mesmo desenho de ${first.f}`);
    }
  }
  return first;
}

export function buildBrand() {
  const logo = sameShape(Object.values(LOGO_FILES).map((v) => v.file));
  const symbol = sameShape(Object.values(SYMBOL_FILES).map((v) => v.file));
  const [wordmark, ringA, ringB] = logo.parts;
  const [symA, symB] = symbol.parts;
  if (!wordmark || !ringA || !ringB || !symA || !symB) throw new Error('logo deve ter palavra e dois anéis; símbolo, dois anéis');
  if (symA.d !== ringA.d || symB.d !== ringB.d) throw new Error('os anéis do símbolo não são os do logo');
  const part = (p: SvgPart) => ({ d: p.d, evenOdd: p.evenOdd });
  return {
    logo: { viewBox: logo.viewBox, wordmark: part(wordmark), ringA: part(ringA), ringB: part(ringB) },
    symbol: { viewBox: symbol.viewBox, ringA: part(symA), ringB: part(symB) },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const brand = buildBrand();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(
    join(OUT, 'brand.ts'),
    `// Gerado por packages/design-tokens/brand/build.ts a partir de brand/*.svg — não edite.\n` +
      `export const brand = ${JSON.stringify(brand, null, 2)} as const;\n` +
      `export type LogoVariant = ${Object.keys(LOGO_FILES).map((k) => `'${k}'`).join(' | ')};\n` +
      `export type LogoSymbolVariant = ${Object.keys(SYMBOL_FILES).map((k) => `'${k}'`).join(' | ')};\n`,
  );
}
