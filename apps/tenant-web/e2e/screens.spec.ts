import { expect, test } from '@playwright/test';
import { captureScreen, SCREEN_WIDTHS, screenRoutes } from '@koovela/testing/screens';
import routes from '../app/routes.ts';

/** Captura de cada rota a 1440 e 390 px para o artefato "telas" do CI (prompt C da auditoria de telas). */
for (const route of screenRoutes(routes)) {
  for (const width of SCREEN_WIDTHS) {
    test(`tela ${route.id} ${route.path} @${width}`, async ({ page }) => {
      // A tela abre sem erro do servidor (SSR) antes de virar artefato.
      expect(await captureScreen(page, route, width)).toBeLessThan(500);
    });
  }
}
