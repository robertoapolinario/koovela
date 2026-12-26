import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const run = promisify(execFile);

/**
 * O `core` e os `workers` carregam o domínio com o Node puro, sem empacotador. O vitest resolve
 * `./x.js` para `./x.ts` e por isso não vê importação quebrada: aqui quem importa é o próprio Node.
 */
describe('domínio notification no Node puro', () => {
  it('src/index.ts carrega e expõe o módulo do domínio', async () => {
    const entry = new URL('../index.ts', import.meta.url).href;
    const { stdout } = await run(process.execPath, [
      '--input-type=module',
      '-e',
      `const m = await import(${JSON.stringify(entry)}); process.stdout.write(m.domainModule.name);`,
    ]);
    expect(stdout).toBe('notification');
    // Outro processo, com cache frio: na máquina do CI, dividida com os outros pacotes, passa dos 5 s do padrão.
  }, 60_000);
});
