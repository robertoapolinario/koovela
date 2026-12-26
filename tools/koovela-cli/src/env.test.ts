import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ensureEnv } from './env.ts';

const EXAMPLE = fileURLToPath(new URL('../../../.env.example', import.meta.url));

describe('.env do ambiente local', () => {
  it('toda credencial entre domínios e senha de banco do exemplo sai preenchida', () => {
    const dir = mkdtempSync(join(tmpdir(), 'koovela-env-'));
    try {
      ensureEnv(EXAMPLE, join(dir, '.env'));
      const lines = readFileSync(join(dir, '.env'), 'utf8').split('\n').filter((l) => /^(\w+_SERVICE_TOKEN|MYSQL_PASSWORD_\w+)=/.test(l));
      expect(lines.length).toBeGreaterThan(10);
      expect(lines.filter((l) => l.endsWith('=')).map((l) => l.slice(0, -1))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
