import { renderRouter, screen } from 'expo-router/testing-library';

/** Barra de abas do consumidor com os ícones do Figma (4:114): um por aba, decorativo, com a cor da aba. */
describe('ícones das abas do consumidor', () => {
  it('cada aba desenha o ícone do contrato', async () => {
    await renderRouter('app', { initialUrl: '/' });
    expect(await screen.findByTestId('screen-C03')).toBeTruthy();
    for (const icon of ['calendar', 'repeat', 'gift', 'user']) {
      expect(screen.getAllByTestId(`icon-${icon}`).length).toBeGreaterThan(0);
    }
  });
});
