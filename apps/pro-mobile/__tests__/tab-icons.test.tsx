import { renderRouter, screen } from 'expo-router/testing-library';

/** Barra de abas do colaborador com os ícones do Figma (4:199): um por aba, decorativo (oculto do leitor de tela), com a cor da aba. */
describe('ícones das abas do colaborador', () => {
  it('cada aba desenha o ícone do contrato', async () => {
    await renderRouter('app', { initialUrl: '/' });
    expect(await screen.findByTestId('screen-K01')).toBeTruthy();
    for (const icon of ['calendar', 'wallet', 'flag', 'user']) {
      expect(screen.getAllByTestId(`icon-${icon}`, { includeHiddenElements: true }).length).toBeGreaterThan(0);
    }
  });
});
