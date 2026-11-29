import { ROUTES } from './generated/routes.ts';

/**
 * Ação da matriz para uma requisição (spec 003, T043): o caminho do OpenAPI vira um padrão
 * (`{id}` = um segmento). Sem rota no contrato → `undefined` (o gateway nega).
 */
const compiled = ROUTES.map((r) => ({ ...r, re: new RegExp(`^${r.path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\\{[^}]+\\\}/g, '[^/]+').replace(/\{[^}]+\}/g, '[^/]+')}$`) }));

export function actionFor(method: string, url: string): string | undefined {
  const path = url.split('?')[0] ?? '';
  const m = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
  return compiled.find((r) => r.method === m && r.re.test(path))?.action;
}
