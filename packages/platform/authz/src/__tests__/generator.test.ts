import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { casesFor, loadMatrix, loadRoutes, render } from '../generator/generate.ts';

// T038 — gerador: YAML válido pelo schema; um teste por célula; papel ausente = deny; pending = deny.
const yamlText = readFileSync(fileURLToPath(new URL('../../../../contracts/rbac/permissions.yaml', import.meta.url)), 'utf8');

describe('gerador da matriz', () => {
  it('a matriz do repositório é válida e o gerado está em dia', { timeout: 30_000 }, () => {
    const m = loadMatrix(yamlText);
    expect(m.version).toBe(1);
    const files = render(m, loadRoutes());
    const dir = fileURLToPath(new URL('../generated/', import.meta.url));
    for (const [f, content] of files) expect(readFileSync(dir + f, 'utf8'), f).toBe(content);
  });

  it('YAML fora do schema é recusado', () => {
    expect(() => loadMatrix('version: 1\nroles: [owner]\nactions: { x.y: { scope: galaxy, cells: {} } }\n')).toThrow(/inválido/);
    expect(() => loadMatrix('version: 1\nroles: [owner]\nactions: { x.y: { scope: network, cells: { owner: maybe } } }\n')).toThrow(/inválido/);
  });

  it('papel desconhecido e permissão concedível fora de grantable são recusados', () => {
    expect(() => loadMatrix('version: 1\nroles: [owner]\nactions: { x.y: { scope: network, cells: { manager: allow } } }\n')).toThrow(/papel desconhecido/);
    expect(() => loadMatrix("version: 1\nroles: [manager]\ngrantable: []\nactions: { x.y: { scope: branch, cells: { manager: { allow_if_granted: 'a.b' } } } }\n")).toThrow(/grantable/);
  });

  it('um caso por papel em toda ação; papel ausente e ação pendente geram deny', () => {
    const m = loadMatrix('version: 1\nroles: [owner, manager]\nactions:\n  a.b: { scope: network, cells: { owner: allow } }\n  c.d: { scope: network, pending: PEN-99, cells: { owner: allow } }\n');
    const ab = casesFor(m, 'a.b');
    expect(ab.map((c) => c.role)).toEqual(['owner', 'manager']);
    expect(ab[1]).toMatchObject({ cell: 'absent', checks: [[expect.any(String), expect.any(Object), 'forbidden']] });
    expect(casesFor(m, 'c.d').every((c) => c.checks.every(([, , e]) => e === 'forbidden'))).toBe(true);
    // 2 ações × 2 papéis = 4 arquivos de célula (+ matrix.ts)
    expect([...render(m).keys()].filter((k) => k.startsWith('__tests__/'))).toHaveLength(2);
  });
});
