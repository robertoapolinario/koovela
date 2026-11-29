import { CLIENT_POLL_MS } from './constants.ts';
import { DEFINITIONS, type FlagKey } from './generated/definitions.ts';

export { CLIENT_POLL_MS, EDGE_POLL_MS } from './constants.ts';

/**
 * Flags nos clientes (spec 004, T037/T038; REQ-FLG-004..006; research R10): `GET /v1/flags` devolve as
 * flags já avaliadas para o contexto (o tenant vem da credencial ou do slug, nunca do cliente). Polling
 * de 60 s e ao voltar ao foco/primeiro plano, com `ETag`; o último valor fica guardado (localStorage na
 * web, armazenamento seguro no app) e, sem ele, vale o `safe_value` da definição. Sem dependência de
 * Node: roda no navegador e no React Native.
 */
export interface FlagsResponse {
  readonly version: string;
  readonly flags: Readonly<Record<string, boolean>>;
}
export type FlagsFetcher = (etag: string | undefined) => Promise<{ readonly status: 200; readonly etag?: string | undefined; readonly body: FlagsResponse } | { readonly status: 304 }>;
export interface FlagStorage {
  get(): Promise<string | null>;
  set(value: string): Promise<void>;
}

export const SAFE_VALUES: Readonly<Record<string, boolean>> = Object.fromEntries(Object.entries(DEFINITIONS).map(([k, d]) => [k, d.safe_value]));

export class ClientFlags {
  private values: Record<string, boolean> = { ...SAFE_VALUES };
  private etag: string | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly listeners = new Set<() => void>();
  private readonly fetcher: FlagsFetcher;
  private readonly storage: FlagStorage | undefined;
  private readonly pollMs: number;
  /** Atualizado com sucesso pelo menos uma vez nesta sessão (o app atualiza antes da primeira escrita). */
  fresh = false;

  constructor(opts: { readonly fetcher: FlagsFetcher; readonly storage?: FlagStorage; readonly pollMs?: number }) {
    this.fetcher = opts.fetcher;
    this.storage = opts.storage;
    // 50 s: com os 5 s da borda lendo o Redis, a mudança chega ao cliente em até 60 s (REQ-FLG-005).
    this.pollMs = opts.pollMs ?? CLIENT_POLL_MS;
  }

  isEnabled(key: FlagKey): boolean {
    return this.values[key] ?? SAFE_VALUES[key] ?? false;
  }

  snapshot(): Readonly<Record<string, boolean>> {
    return this.values;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Último valor guardado (antes da primeira resposta). */
  async hydrate(): Promise<void> {
    const raw = await this.storage?.get().catch(() => null);
    if (!raw) return;
    try {
      const saved = JSON.parse(raw) as { etag?: string; flags: Record<string, boolean> };
      this.etag = saved.etag;
      this.apply(saved.flags);
    } catch {
      /* valor guardado ilegível: fica o seguro */
    }
  }

  async refresh(): Promise<boolean> {
    try {
      const r = await this.fetcher(this.etag);
      this.fresh = true;
      if (r.status === 304) return false;
      this.etag = r.etag;
      this.apply(r.body.flags);
      await this.storage?.set(JSON.stringify({ etag: r.etag, flags: r.body.flags })).catch(() => undefined);
      return true;
    } catch {
      // Sem rede ou API fora: mantém o último valor conhecido (REQ-FLG-006).
      return false;
    }
  }

  async start(): Promise<void> {
    await this.hydrate();
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.pollMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private apply(flags: Readonly<Record<string, boolean>>): void {
    const next = { ...SAFE_VALUES, ...flags };
    const changed = Object.keys(next).some((k) => next[k] !== this.values[k]);
    this.values = next;
    if (changed) for (const l of this.listeners) l();
  }
}

/** Web (T037): último valor no localStorage e atualização ao voltar ao foco. */
export function webFlags(fetcher: FlagsFetcher, opts: { readonly storageKey?: string; readonly pollMs?: number } = {}): ClientFlags {
  const key = opts.storageKey ?? 'koovela.flags';
  // Sem depender dos tipos do DOM: o pacote também roda no servidor e no React Native.
  const g = globalThis as { localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void }; document?: { visibilityState: string; addEventListener(t: string, cb: () => void): void } };
  const ls = g.localStorage;
  const storage: FlagStorage | undefined = ls ? { get: async () => ls.getItem(key), set: async (v) => ls.setItem(key, v) } : undefined;
  const flags = new ClientFlags({ fetcher, ...(storage ? { storage } : {}), ...(opts.pollMs ? { pollMs: opts.pollMs } : {}) });
  const doc = g.document;
  if (doc) doc.addEventListener('visibilitychange', () => doc.visibilityState === 'visible' && void flags.refresh());
  return flags;
}

/**
 * React Native (T038): último valor no armazenamento seguro do app e atualização ao voltar ao primeiro
 * plano. `beforeWrite` garante a atualização antes da primeira escrita depois de reconectar (edge case
 * "app do colaborador offline").
 */
export function nativeFlags(fetcher: FlagsFetcher, deps: { readonly storage: FlagStorage; readonly onForeground: (cb: () => void) => void; readonly pollMs?: number }): ClientFlags & { beforeWrite(): Promise<void> } {
  const flags = new ClientFlags({ fetcher, storage: deps.storage, ...(deps.pollMs ? { pollMs: deps.pollMs } : {}) });
  deps.onForeground(() => {
    flags.fresh = false;
    void flags.refresh();
  });
  return Object.assign(flags, {
    async beforeWrite() {
      if (!flags.fresh) await flags.refresh();
    },
  });
}
