/**
 * Testes de funcionalidade atrás de flag rodam ligada e desligada (spec 004, T039; REQ-FLG-013).
 * Uso: `withFlag('platform.example_banner', [true, false], (on) => { it(...) })`. O `flags-check` (T058)
 * exige um `withFlag` para cada flag `release`. Funciona com o `describe` do Vitest e do Jest.
 */
type Describe = (name: string, fn: () => void) => void;

export function withFlag(key: string, values: readonly boolean[], body: (value: boolean, flags: Readonly<Record<string, boolean>>) => void): void {
  if (!values.includes(true) || !values.includes(false)) throw new Error(`withFlag(${key}): cubra ligada e desligada`);
  const describe = (globalThis as { describe?: Describe }).describe;
  if (!describe) throw new Error('withFlag precisa do describe do runner de testes');
  for (const v of values) describe(`${key} ${v ? 'ligada' : 'desligada'}`, () => body(v, { [key]: v }));
}
