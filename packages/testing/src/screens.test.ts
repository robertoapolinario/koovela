import { describe, expect, it } from 'vitest';
import { screenRoutes } from './screens.ts';

/** Captura de telas do CI (prompt C): uma entrada por rota com id e caminho fixo. */
describe('screenRoutes', () => {
  it('junta prefixos, segue layouts e mantém a ordem do routes.ts', () => {
    const routes = [
      { file: 'layout.tsx', children: [{ id: 'P01', index: true }, { id: 'P03', path: 'agenda' }, { id: 'P26b', path: 'settings/notifications/usage' }] },
      { id: 'staff-login', path: 'entrar' },
      { path: 'pro', children: [{ file: 'pro-layout.tsx', children: [{ id: 'KD1', index: true }, { id: 'KD6', path: 'profile/notifications' }] }] },
    ];
    expect(screenRoutes(routes)).toEqual([
      { id: 'P01', path: '/' },
      { id: 'P03', path: '/agenda' },
      { id: 'P26b', path: '/settings/notifications/usage' },
      { id: 'staff-login', path: '/entrar' },
      { id: 'KD1', path: '/pro' },
      { id: 'KD6', path: '/pro/profile/notifications' },
    ]);
  });

  it('deixa de fora curinga, parâmetro e rota sem id', () => {
    const routes = [
      { id: 'W11', path: 'agendamentos/:id' },
      { path: '*' },
      { id: 'onboarding', path: 'onboarding/:step' },
      { path: 'sem-id' },
      { id: 'W06', path: 'agendamentos' },
    ];
    expect(screenRoutes(routes)).toEqual([{ id: 'W06', path: '/agendamentos' }]);
  });
});
