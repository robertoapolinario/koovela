import { brand } from '@koovela/design-tokens/brand';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Logo, LogoSymbol } from '../components/Logo.tsx';

/** Logo e símbolo (D56, REQ-FND-066): desenho de brand/, nome acessível e cores só pelos tokens color.logo.*. */
const paths = (html: string) => [...html.matchAll(/<path class="([^"]+)" d="([^"]+)"/g)].map(([, cls, d]) => ({ cls, d }));
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

describe('Logo', () => {
  it.each(['positive', 'negative', 'mono-dark', 'mono-light'] as const)('%s desenha palavra e anéis de brand/', (variant) => {
    const html = renderToStaticMarkup(<Logo variant={variant} />);
    expect(html).toContain(`data-variant="${variant}"`);
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Koovela"');
    expect(html).toContain(`viewBox="${brand.logo.viewBox}"`);
    expect(paths(html)).toEqual([
      { cls: 'kv-logo-wordmark', d: brand.logo.wordmark.d },
      { cls: 'kv-logo-ring-a', d: brand.logo.ringA.d },
      { cls: 'kv-logo-ring-b', d: brand.logo.ringB.d },
    ]);
    expect(html).not.toMatch(/fill="#/);
  });

  it('LogoSymbol desenha só os dois anéis', () => {
    const html = renderToStaticMarkup(<LogoSymbol variant="negative" />);
    expect(paths(html)).toEqual([
      { cls: 'kv-logo-ring-a', d: brand.symbol.ringA.d },
      { cls: 'kv-logo-ring-b', d: brand.symbol.ringB.d },
    ]);
  });

  it('cada versão pinta as partes com os tokens color.logo.*', () => {
    const block = css.slice(css.indexOf('.kv-logo, .kv-logo-symbol'));
    for (const token of ['--color-logo-wordmark', '--color-logo-ring-a', '--color-logo-ring-b', '--color-logo-on-dark', '--color-logo-ring-b-on-dark', '--color-text-on-brand']) {
      expect(block).toContain(`var(${token})`);
    }
    expect(block).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});
