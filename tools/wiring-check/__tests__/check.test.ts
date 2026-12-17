import { describe, expect, it } from 'vitest';
import { check } from '../src/check.ts';

// Portão contra trabalho declarado pronto sem estar ligado ao produto (lições da spec 012, US1).
const base = (extra: Record<string, string> = {}) =>
  new Map(
    Object.entries({
      'runtimes/core/src/registry.ts': "x: async () => (await import('@koovela/svc-x')).domainModule,",
      'services/x/package.json': '{ "name": "@koovela/svc-x" }',
      'services/x/src/index.ts': "import { registerFooRoutes } from './http/foo.ts';",
      'services/x/src/http/foo.ts': 'export function registerFooRoutes(app) {}',
      'services/gateway/package.json': '{ "name": "@koovela/gateway" }',
      'services/gateway/Dockerfile': 'FROM node',
      'apps/web/app/routes.ts': "route('a', 'routes/a.tsx'),",
      'apps/web/app/routes/a.tsx': "import { Part } from './part.tsx';",
      'apps/web/app/routes/part.tsx': 'export function Part() {}',
      'services/x/src/foo.test.ts': 'expect(res.statusCode).toBe(201);\nexpect(typeof x).toBe("function");',
      ...extra,
    }),
  );

describe('wiring-check', () => {
  it('tudo ligado e teste com asserção de comportamento: sem erro', () => {
    expect(check(base())).toEqual({ errors: [], allowed: [] });
  });

  it('domínio fora do registry falha; serviço com Dockerfile próprio fica de fora', () => {
    const { errors } = check(base({ 'services/y/package.json': '{ "name": "@koovela/svc-y" }' }));
    expect(errors.map((e) => [e.rule, e.path])).toEqual([['orphan_domain', 'services/y']]);
  });

  it('register…Routes importada só por teste falha', () => {
    const { errors } = check(
      base({
        'services/x/src/http/bar.ts': 'export async function registerBarRoutes(app) {}',
        'services/x/src/http/bar.test.ts': "import { registerBarRoutes } from './bar.ts';\nexpect(r.statusCode).toBe(401);",
      }),
    );
    expect(errors.map((e) => [e.rule, e.path])).toEqual([['orphan_routes', 'services/x/src/http/bar.ts']]);
  });

  it('tela fora do routes.ts e não importada falha', () => {
    const { errors } = check(base({ 'apps/web/app/routes/b.tsx': 'export default function B() {}' }));
    expect(errors.map((e) => [e.rule, e.path])).toEqual([['orphan_screen', 'apps/web/app/routes/b.tsx']]);
  });

  it('teste em que toda asserção só confere existência falha', () => {
    const { errors } = check(base({ 'services/x/src/oco.int.test.ts': "expect(typeof f).toBe('function');\nexpect(p).toBeDefined();" }));
    expect(errors.map((e) => [e.rule, e.path])).toEqual([['hollow_test', 'services/x/src/oco.int.test.ts']]);
  });

  it('exceção listada vira aviso; exceção que não vale mais falha', () => {
    const files = base({ 'apps/web/app/routes/b.tsx': 'export default function B() {}' });
    const out = check(files, ['# comentário', 'orphan_screen apps/web/app/routes/b.tsx dívida antiga', 'hollow_test services/x/src/foo.test.ts já corrigido']);
    expect(out.allowed.map((e) => e.path)).toEqual(['apps/web/app/routes/b.tsx']);
    expect(out.errors.map((e) => [e.rule, e.path])).toEqual([['stale_allow', 'services/x/src/foo.test.ts']]);
  });
});

describe('unrun_test', () => {
  it('teste num pacote sem script "test" falha; com o script, passa', () => {
    const files = base({
      'apps/web/package.json': '{ "name": "@koovela/web", "scripts": { "lint": "eslint app" } }',
      'apps/web/app/routes/a.test.tsx': 'expect(html).toContain("P19");',
      'apps/web/e2e/a.spec.ts': 'expect(page).toBeTruthy();',
    });
    expect(check(files).errors.map((e) => [e.rule, e.path])).toEqual([['unrun_test', 'apps/web/app/routes/a.test.tsx']]);
    files.set('apps/web/package.json', '{ "name": "@koovela/web", "scripts": { "test": "vitest run" } }');
    expect(check(files).errors).toEqual([]);
  });
});
