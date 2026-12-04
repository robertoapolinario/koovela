import { describe, expect, it } from 'vitest';
import { assertStrongPassword, hibpCheck } from './password.ts';

describe('lista local de senhas comuns', () => {
  it('bloqueia senha da lista local quando HIBP está desabilitado e aceita senha forte', async () => {
    const check = hibpCheck({ enabled: false });
    await expect(assertStrongPassword('password1234', check)).rejects.toMatchObject({ code: 'identity.password_breached' });
    await expect(assertStrongPassword('uma senha boa e longa', check)).resolves.toBeUndefined();
  });
});
