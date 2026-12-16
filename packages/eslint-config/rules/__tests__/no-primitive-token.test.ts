import { RuleTester } from 'eslint';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import tseslint from 'typescript-eslint';
import { afterAll, describe, expect, it } from 'vitest';
import noPrimitiveToken, { PRIMITIVE_CSS_VAR } from '../no-primitive-token.js';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { parser: tseslint.parser } });
const ui = 'apps/web/app/a.tsx';

tester.run('no-primitive-token', noPrimitiveToken, {
  valid: [
    { code: 'const c = tokens.color; const bg = c.surface.page;', filename: ui },
    { code: 'const s = { color: tokens.color.text.brand, bg: tokens.color.surface["brand-subtle"] };', filename: ui },
    { code: 'const fb = tokens.color.feedback.error.fg;', filename: ui },
    { code: 'const css = "var(--color-surface-brand)";', filename: ui },
    { code: 'const brand = tenant.brand; const n = user.neutral;', filename: ui },
    { code: 'const c = tokens.color; const x = c.brand.terracota.DEFAULT;', filename: 'packages/design-tokens/__tests__/a.ts' },
  ],
  invalid: [
    { code: 'const c = tokens.color; const bg = c.brand.creme["50"];', filename: ui, errors: [{ messageId: 'semantic' }] },
    { code: 'const x = tokens.color.neutral["900"];', filename: ui, errors: [{ messageId: 'semantic' }] },
    { code: 'const c = tokens.color; const t = c.feedback.error["700"];', filename: ui, errors: [{ messageId: 'semantic' }] },
    { code: 'const css = "var(--color-brand-terracota-100)";', filename: ui, errors: [{ messageId: 'semantic' }] },
    { code: 'const css = `background: var(--color-neutral-100)`;', filename: ui, errors: [{ messageId: 'semantic' }] },
    { code: 'const css = "var(--color-brand-oliveira)";', filename: ui, errors: [{ messageId: 'semantic' }] },
  ],
});

/** O ESLint não lê CSS: a mesma regra vale para as folhas de estilo das webs e do ui-web. */
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const SKIP = new Set(['node_modules', 'dist', 'build', '.react-router', '.turbo', 'test-results', 'playwright-report', 'coverage', '.git']);
function* cssFiles(dir: string): Generator<string> {
  for (const n of readdirSync(dir)) {
    if (SKIP.has(n)) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) yield* cssFiles(p);
    else if (n.endsWith('.css')) yield p;
  }
}

describe('no-primitive-token nas folhas de estilo', () => {
  it('reconhece os primitivos', () => {
    expect(PRIMITIVE_CSS_VAR.test('var(--color-brand-creme-50)')).toBe(true);
    expect(PRIMITIVE_CSS_VAR.test('var(--color-neutral-900)')).toBe(true);
    expect(PRIMITIVE_CSS_VAR.test('var(--color-feedback-error-700)')).toBe(true);
    expect(PRIMITIVE_CSS_VAR.test('var(--color-feedback-error-fg)')).toBe(false);
    expect(PRIMITIVE_CSS_VAR.test('var(--color-surface-brand-subtle)')).toBe(false);
  });

  it('nenhum CSS fora de packages/design-tokens usa primitivo', () => {
    const files = ['apps', 'packages'].flatMap((d) => [...cssFiles(join(root, d))]).filter((f) => !/[\\/]packages[\\/]design-tokens[\\/]/.test(f));
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.flatMap((f) =>
      readFileSync(f, 'utf8')
        .split('\n')
        .flatMap((line, i) => (PRIMITIVE_CSS_VAR.test(line) ? [`${relative(root, f)}:${i + 1}`] : [])),
    );
    expect(offenders).toEqual([]);
  });
});
