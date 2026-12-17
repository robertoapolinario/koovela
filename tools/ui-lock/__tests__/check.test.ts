import { describe, expect, it } from 'vitest';
import { check, ROUTE_ID } from '../src/check.ts';

// Trava de interface (prompt C da auditoria de telas): estilo e componentes só pela @koovela/ui-web.
const clean = new Map(
  Object.entries({
    'apps/web/app/routes.ts': "route('a', 'routes/a.tsx', { id: 'P19' }), route('b', 'routes/b.tsx', { id: 'W12-confirm' }),",
    'apps/web/app/routes/a.tsx': "import { Button } from '@koovela/ui-web';\n// cor de exemplo #fff no comentário não conta\nexport default () => <Button className=\"kv-x\">ok</Button>;",
    'apps/web/app/app.css': '.x { color: var(--color-text-primary); padding: var(--space-4); } /* 12px num comentário */',
    'apps/web/app/routes/a.test.tsx': 'render(<div style={{ color: "#fff", width: "10px" }} />);',
    'apps/web/e2e/a.spec.ts': "await page.setViewportSize({ width: 390, height: 844 }); const c = '#000';",
    'packages/ui-web/src/styles.css': '.kv { width: 1px; color: #fff; }',
  }),
);
const withFile = (path: string, content: string) => new Map([...clean, [path, content]]);
const rules = (r: ReturnType<typeof check>) => r.errors.map((e) => [e.rule, e.path, e.count]);

describe('ui-lock', () => {
  it('app limpo: sem erro; testes, e2e e pacotes ficam de fora', () => {
    expect(check(clean)).toEqual({ errors: [], allowed: [] });
  });

  it('style={{…}} no app falha, com a contagem', () => {
    const r = check(withFile('apps/web/app/routes/b.tsx', '<p style={{ margin: 0 }} /><p style={{ gap: 1 }} />'));
    expect(rules(r)).toEqual([['inline_style', 'apps/web/app/routes/b.tsx', 2]]);
  });

  it.each([
    ['hex em .tsx', 'apps/web/app/routes/b.tsx', "const c = '#A74824';"],
    ['px em .tsx', 'apps/web/app/routes/b.tsx', "const w = '24px';"],
    ['hex em .css', 'apps/web/app/b.css', '.b { color: #fff; }'],
    ['px em .css', 'apps/web/app/b.css', '.b { width: 120px; }'],
  ])('%s falha como raw_value', (_, path, content) => {
    expect(rules(check(withFile(path, content)))).toEqual([['raw_value', path, 1]]);
  });

  it('âncora e entidade não são cor', () => {
    expect(check(withFile('apps/web/app/routes/b.tsx', "<a href=\"#conteudo\">x</a>; const s = '&#123;'; const id = 'a#b';")).errors).toEqual([]);
  });

  it('componente de UI de outra biblioteca falha; a ui-web e libs sem UI passam', () => {
    const r = check(withFile('apps/web/app/routes/b.tsx', "import * as Dialog from '@radix-ui/react-dialog';\nimport { Home } from 'lucide-react';\nimport { useQuery } from '@tanstack/react-query';\nimport { Alert } from '@koovela/ui-web';"));
    expect(rules(r)).toEqual([['foreign_ui', 'apps/web/app/routes/b.tsx', 2]]);
  });

  it.each(['P19', 'P26b', 'KD7', 'W12-confirm', 'P26-client-profile', 'G01'])('id %s segue o padrão do Figma', (id) => {
    expect(ROUTE_ID.test(id)).toBe(true);
  });

  it.each(['staff-login', 'W-avisos', 'P-terms', 'p19', 'KD5_payee'])('id %s fora do padrão falha', (id) => {
    const r = check(withFile('apps/web/app/routes.ts', `route('x', 'routes/x.tsx', { id: '${id}' }),`));
    expect(rules(r)).toEqual([['route_id', `web:${id}`, 1]]);
  });

  describe('exceções só diminuem', () => {
    const debt = withFile('apps/web/app/routes/b.tsx', '<p style={{ margin: 0 }} /><p style={{ gap: 1 }} />');

    it('no teto: permitida', () => {
      const r = check(debt, ['inline_style apps/web/app/routes/b.tsx 2 dívida antiga']);
      expect(r.errors).toEqual([]);
      expect(r.allowed.map((f) => f.path)).toEqual(['apps/web/app/routes/b.tsx']);
    });

    it('acima do teto: falha', () => {
      expect(rules(check(debt, ['inline_style apps/web/app/routes/b.tsx 1 dívida antiga']))).toEqual([['inline_style', 'apps/web/app/routes/b.tsx', 2]]);
    });

    it('abaixo do teto: pede para baixar o número', () => {
      expect(rules(check(debt, ['inline_style apps/web/app/routes/b.tsx 3 dívida antiga']))).toEqual([['allow_shrank', 'apps/web/app/routes/b.tsx', 2]]);
    });

    it('corrigida: pede para remover a linha', () => {
      expect(rules(check(clean, ['inline_style apps/web/app/routes/b.tsx 2 dívida antiga']))).toEqual([['stale_allow', 'apps/web/app/routes/b.tsx', 0]]);
    });

    it('comentários e linhas vazias do allow.txt são ignorados', () => {
      expect(check(clean, ['# comentário', '', '   '])).toEqual({ errors: [], allowed: [] });
    });
  });
});
