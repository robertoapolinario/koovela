import { describe, expect, it } from 'vitest';
import { appOriginFromLocation, publicOriginFromLocation, safeBackTarget } from '../app/host.ts';

describe('consumer-web host helpers', () => {
  it('mapeia origens entre vitrine pública e shell autenticado em local, dev e produção', () => {
    expect(appOriginFromLocation({ protocol: 'https:', host: 'dev.koovela.com', hostname: 'dev.koovela.com' })).toBe(
      'https://app-dev.koovela.com',
    );
    expect(appOriginFromLocation({ protocol: 'https:', host: 'koovela.com', hostname: 'koovela.com' })).toBe(
      'https://app.koovela.com',
    );
    expect(appOriginFromLocation({ protocol: 'http:', host: 'koovela.localhost:4170', hostname: 'koovela.localhost' })).toBe(
      'http://app.koovela.localhost:4170',
    );
    expect(publicOriginFromLocation({ protocol: 'https:', host: 'app-dev.koovela.com', hostname: 'app-dev.koovela.com' })).toBe(
      'https://dev.koovela.com',
    );
    expect(publicOriginFromLocation({ protocol: 'http:', host: 'app.koovela.localhost:4170', hostname: 'app.koovela.localhost' })).toBe(
      'http://koovela.localhost:4170',
    );
  });

  it('aceita volta relativa ou da vitrine pública do mesmo ambiente e rejeita domínio externo', () => {
    const devApp = { protocol: 'https:', host: 'app-dev.koovela.com', hostname: 'app-dev.koovela.com' };
    expect(safeBackTarget('/appointments', devApp)).toEqual({ external: false, url: '/appointments' });
    expect(safeBackTarget('//evil.com/x', devApp)).toBeNull();
    expect(safeBackTarget('https://evil.com/agendar', devApp)).toBeNull();
    expect(safeBackTarget('https://dev.koovela.com/barbearia/agendar?slot=123', devApp)).toEqual({
      external: true,
      url: 'https://dev.koovela.com/barbearia/agendar?slot=123',
    });
  });
});
