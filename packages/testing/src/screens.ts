import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

/** Larguras da captura de telas (prompt C da auditoria): desktop do protótipo e celular. */
export const SCREEN_WIDTHS = [1440, 390] as const;

/** Forma mínima de uma entrada do routes.ts (@react-router/dev/routes). */
export interface RouteEntry {
  readonly id?: string | undefined;
  readonly path?: string | undefined;
  readonly index?: boolean | undefined;
  readonly children?: readonly RouteEntry[] | undefined;
}

export interface ScreenRoute {
  readonly id: string;
  readonly path: string;
}

/**
 * Rotas com id e caminho fixo, na ordem do routes.ts, para capturar cada tela. Ficam de fora o curinga (*) e
 * os caminhos com parâmetro (:id), que pedem dado de exemplo; layouts sem caminho só repassam aos filhos.
 */
export function screenRoutes(entries: readonly RouteEntry[], base = ''): ScreenRoute[] {
  const out: ScreenRoute[] = [];
  for (const e of entries) {
    const path = e.path === undefined ? base : `${base}/${e.path}`.replace(/\/+/g, '/');
    if (e.children) out.push(...screenRoutes(e.children, path));
    const target = path === '' ? '/' : path;
    if (e.id && (e.index || e.path !== undefined) && !/[:*]/.test(target)) out.push({ id: e.id, path: target });
  }
  return out;
}

/** Captura a tela inteira em `screenshots/<id>-<largura>.png` (artefato do CI); devolve o status HTTP da página. */
export async function captureScreen(page: Page, route: ScreenRoute, width: number, dir = 'screenshots'): Promise<number> {
  await page.setViewportSize({ width, height: width >= 1024 ? 900 : 844 });
  const res = await page.goto(route.path);
  await page.waitForLoadState('networkidle').catch(() => undefined);
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${route.id}-${width}.png`), fullPage: true, animations: 'disabled' });
  return res?.status() ?? 0;
}
