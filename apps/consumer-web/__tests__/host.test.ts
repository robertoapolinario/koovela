import { describe, expect, it } from 'vitest';
import { appOriginFromLocation, publicOriginFromLocation, safeBackTarget } from '../app/host.ts';

describe('consumer-web host helpers', () => {
  it('mapeia origens entre vitrine pública e shell autenticado em local, staging e produção', () => {
    expect(appOriginFromLocation({ protocol: 'https:', host: 'staging.koovela.com', hostname: 'staging.koovela.com' })).toBe(
      'https://app-stg.koovela.com',
    );
    expect(appOriginFromLocation({ protocol: 'https:', host: 'koovela.com', hostname: 'koovela.com' })).toBe(
      'https://app.koovela.com',
    );
    expect(appOriginFromLocation({ protocol: 'http:', host: 'koovela.localhost:4170', hostname: 'koovela.localhost' })).toBe(
      'http://app.koovela.localhost:4170',
    );
    expect(publicOriginFromLocation({ protocol: 'https:', host: 'app-stg.koovela.com', hostname: 'app-stg.koovela.com' })).toBe(
      'https://staging.koovela.com',
    );
    expect(publicOriginFromLocation({ protocol: 'http:', host: 'app.koovela.localhost:4170', hostname: 'app.koovela.localhost' })).toBe(
      'http://koovela.localhost:4170',
    );
  });

  it('aceita volta relativa ou da vitrine pública do mesmo ambiente e rejeita domínio externo', () => {
    const stgApp = { protocol: 'https:', host: 'app-stg.koovela.com', hostname: 'app-stg.koovela.com' };
    expect(safeBackTarget('/appointments', stgApp)).toEqual({ external: false, url: '/appointments' });
    expect(safeBackTarget('//evil.com/x', stgApp)).toBeNull();
    expect(safeBackTarget('https://evil.com/agendar', stgApp)).toBeNull();
    expect(safeBackTarget('https://staging.koovela.com/barbearia/agendar?slot=123', stgApp)).toEqual({
      external: true,
      url: 'https://staging.koovela.com/barbearia/agendar?slot=123',
    });
  });
});
