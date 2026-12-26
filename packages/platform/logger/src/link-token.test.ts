import { describe, expect, it } from 'vitest';
import { redactString } from './redaction.ts';

describe('links que valem como credencial (spec 011)', () => {
  it.each([
    ['/v1/a/', 'AZaZ09_-AZaZ09_-AZaZ09_-AZaZ09_-AZaZ09_-AZa', '/confirm-attendance'],
    ['/v1/unsubscribe/', 'AZaZ09_-AZaZ09_-AZaZ09.reminders.email.AZaZ09_-AZaZ09_-AZaZ09', ''],
  ])('%s: o token não chega ao log', (prefix, token, suffix) => {
    expect(redactString(`GET ${prefix}${token}${suffix}`)).toBe(`GET ${prefix}[token]${suffix}`);
  });

  it('não mexe nos outros caminhos', () => {
    expect(redactString('/v1/consumer/inbox?cursor=01900000-0000-7000-8000-00000000000a')).toContain('/v1/consumer/inbox?cursor=');
  });
});
