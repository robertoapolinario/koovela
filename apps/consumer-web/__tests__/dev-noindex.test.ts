import { describe, expect, it } from 'vitest';
import { isDevHostname, robotsTxtFor } from '../app/host.ts';

describe('dev sem indexação (REQ-FND-035)', () => {
  it('reconhece só os hosts do dev', () => {
    expect(isDevHostname('dev.koovela.com')).toBe(true);
    expect(isDevHostname('app-dev.koovela.com')).toBe(true);
    expect(isDevHostname('koovela.com')).toBe(false);
    expect(isDevHostname('app.koovela.com')).toBe(false);
    expect(isDevHostname('app.koovela.localhost')).toBe(false);
    expect(isDevHostname('dev.koovela.com.evil.com')).toBe(false);
  });

  it('robots.txt bloqueia tudo no dev e não existe fora dele', () => {
    expect(robotsTxtFor('dev.koovela.com')).toBe('User-agent: *\nDisallow: /\n');
    expect(robotsTxtFor('koovela.com')).toBeNull();
  });
});
