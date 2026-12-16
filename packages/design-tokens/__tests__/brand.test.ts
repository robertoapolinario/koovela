import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildBrand, LOGO_FILES, parseSvg, SYMBOL_FILES } from '../brand/build.ts';
import { brand } from '../dist/brand.ts';

/** Logo e símbolo vêm só de brand/*.svg e pintam cada parte com o token color.logo.* certo (D56, REQ-FND-066). */
const load = (f: string) => JSON.parse(readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')) as Record<string, unknown>;
const tree = { ...load('color.json') } as Record<string, unknown>;
function resolve(path: string, depth = 0): string {
  if (depth > 10) throw new Error(`referência circular: ${path}`);
  let node: unknown = tree;
  for (const seg of path.split('.')) node = (node as Record<string, unknown>)[seg];
  if (node && typeof node === 'object' && 'DEFAULT' in node) node = (node as Record<string, unknown>).DEFAULT;
  const v = (node as { $value?: unknown })?.$value;
  if (typeof v !== 'string') throw new Error(`token sem valor: ${path}`);
  const ref = /^\{(.+)\}$/.exec(v);
  return ref ? resolve(ref[1] as string, depth + 1) : v.toUpperCase();
}
const svg = (f: string) => parseSvg(readFileSync(new URL(`../brand/${f}`, import.meta.url), 'utf8'));

describe('marca (brand/)', () => {
  it.each(Object.entries({ ...LOGO_FILES }))('logo %s: cada parte tem a cor do seu token', (_v, { file, colors }) => {
    expect(svg(file).parts.map((p) => p.fill)).toEqual(colors.map((c) => resolve(c)));
  });
  it.each(Object.entries({ ...SYMBOL_FILES }))('símbolo %s: cada anel tem a cor do seu token', (_v, { file, colors }) => {
    expect(svg(file).parts.map((p) => p.fill)).toEqual(colors.map((c) => resolve(c)));
  });
  it('dist/brand.ts está em dia com os SVGs (rode o build de design-tokens)', () => {
    expect(JSON.parse(JSON.stringify(brand))).toEqual(buildBrand());
  });
  it('o símbolo é o par de anéis do logo', () => {
    expect(brand.symbol.ringA.d).toBe(brand.logo.ringA.d);
    expect(brand.symbol.ringB.d).toBe(brand.logo.ringB.d);
    expect(brand.logo.wordmark.d.length).toBeGreaterThan(100);
  });
});
