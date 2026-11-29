import { createContext, createElement, useContext, useSyncExternalStore, type ReactNode } from 'react';
import { SAFE_VALUES, type ClientFlags } from './client.ts';
import type { FlagKey } from './generated/definitions.ts';

/** Contexto React das flags (web e React Native; spec 004, T037/T038). Sem provedor, vale o valor seguro. */
const FlagsContext = createContext<ClientFlags | null>(null);

export function FlagsProvider(props: { readonly flags: ClientFlags; readonly children?: ReactNode }) {
  return createElement(FlagsContext.Provider, { value: props.flags }, props.children);
}

export function useFlag(key: FlagKey): boolean {
  const flags = useContext(FlagsContext);
  return useSyncExternalStore(
    (cb) => flags?.subscribe(cb) ?? (() => undefined),
    () => (flags ? flags.isEnabled(key) : (SAFE_VALUES[key] ?? false)),
    () => SAFE_VALUES[key] ?? false,
  );
}

/** Leitura de várias flags por chave (ex.: abas do contrato de UI com `flag`). Chave fora do cadastro → desligada. */
export function useFlags(): (key: string) => boolean {
  const flags = useContext(FlagsContext);
  const values = useSyncExternalStore(
    (cb) => flags?.subscribe(cb) ?? (() => undefined),
    () => (flags ? flags.snapshot() : SAFE_VALUES),
    () => SAFE_VALUES,
  );
  return (key) => values[key] ?? false;
}
