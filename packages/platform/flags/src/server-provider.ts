import { metrics, type Counter } from '@opentelemetry/api';
import type { EvaluationContext as OFContext, JsonValue, Provider, ResolutionDetails } from '@openfeature/server-sdk';
import { DEFINITIONS, type FlagKey } from './generated/definitions.ts';
import { evaluate } from './evaluate.ts';
import type { EvaluationContext, FlagSnapshot } from './types.ts';

/**
 * Flags no servidor (spec 004, T034; REQ-FLG-004..006; research R10): snapshot em memória, atualizado
 * por polling do Redis (`flags:snapshot:<env>`, padrão 30 s) e na hora pelo evento
 * `backoffice.feature_flag.changed.v1` (`refresh()`). Avaliação em memória (≤ 1 ms). Falha (Redis fora,
 * snapshot ausente): vale o último valor conhecido; sem ele, o `safe_value` da definição.
 */
export interface SnapshotSource {
  get(): Promise<FlagSnapshot | null>;
}

let evaluations: Counter | undefined;
const counter = () => (evaluations ??= metrics.getMeter('koovela-flags').createCounter('flags.evaluations', { description: 'Avaliações de flag por valor (último uso, higiene T059)' }));

export class ServerFlags {
  private snapshot: FlagSnapshot | null = null;
  private timer: NodeJS.Timeout | undefined;
  private readonly source: SnapshotSource;
  private readonly pollMs: number;

  private readonly onUse: ((key: string) => void) | undefined;
  private readonly lastUse = new Map<string, number>();

  constructor(source: SnapshotSource, opts: { readonly pollMs?: number; readonly onUse?: (key: string) => void } = {}) {
    this.source = source;
    this.pollMs = opts.pollMs ?? 30_000;
    this.onUse = opts.onUse;
  }

  /** Lê o snapshot agora. Falha mantém o último conhecido. */
  async refresh(): Promise<boolean> {
    try {
      const s = await this.source.get();
      if (s) this.snapshot = s;
      return Boolean(s);
    } catch {
      return false;
    }
  }

  start(): void {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.pollMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  get version(): string | null {
    return this.snapshot?.version ?? null;
  }

  isEnabled(key: FlagKey, ctx: EvaluationContext = {}): boolean {
    const value = this.valueOf(key, ctx);
    counter().add(1, { flag: key, value: String(value) });
    // Último uso para a higiene (T059), no máximo uma vez por minuto por flag.
    const now = Date.now();
    if (this.onUse && (this.lastUse.get(key) ?? 0) < now - 60_000) {
      this.lastUse.set(key, now);
      this.onUse(key);
    }
    return value;
  }

  /** Todas as flags avaliadas para o contexto (GET /v1/flags leva só as de cliente). */
  evaluateAll(ctx: EvaluationContext = {}, opts: { readonly clientOnly?: boolean } = {}): Record<string, boolean> {
    const out: Record<string, boolean> = {};
    for (const key of Object.keys(DEFINITIONS) as FlagKey[]) {
      if (opts.clientOnly && !DEFINITIONS[key].client) continue;
      out[key] = this.isEnabled(key, ctx);
    }
    return out;
  }

  private valueOf(key: FlagKey, ctx: EvaluationContext): boolean {
    const def = DEFINITIONS[key];
    const f = this.snapshot?.flags[key];
    if (!f || f.state === 'removed') return def.safe_value;
    return evaluate(key, f.config, ctx);
  }
}

/** Provedor OpenFeature (padrão aberto da CNCF) sobre o mesmo snapshot (research R9). */
export class KoovelaFlagsProvider implements Provider {
  readonly metadata = { name: 'koovela-flags' } as const;
  readonly runsOn = 'server' as const;
  private readonly flags: ServerFlags;

  constructor(flags: ServerFlags) {
    this.flags = flags;
  }

  async resolveBooleanEvaluation(flagKey: string, defaultValue: boolean, context: OFContext): Promise<ResolutionDetails<boolean>> {
    if (!(flagKey in DEFINITIONS)) return { value: defaultValue, reason: 'ERROR', errorCode: 'FLAG_NOT_FOUND' as never };
    const tenantId = typeof context.targetingKey === 'string' ? context.targetingKey : null;
    const vertical = typeof context.vertical === 'string' ? context.vertical : null;
    return { value: this.flags.isEnabled(flagKey as FlagKey, { tenantId, vertical }), reason: this.flags.version ? 'TARGETING_MATCH' : 'DEFAULT' };
  }

  async resolveStringEvaluation(_k: string, defaultValue: string): Promise<ResolutionDetails<string>> {
    return { value: defaultValue, reason: 'DEFAULT' };
  }

  async resolveNumberEvaluation(_k: string, defaultValue: number): Promise<ResolutionDetails<number>> {
    return { value: defaultValue, reason: 'DEFAULT' };
  }

  async resolveObjectEvaluation<T extends JsonValue>(_k: string, defaultValue: T): Promise<ResolutionDetails<T>> {
    return { value: defaultValue, reason: 'DEFAULT' };
  }
}

/** Chave do snapshot no Redis por ambiente (global por definição: flags valem para a plataforma). */
export const snapshotKeyParts = (environment: string): [string, string, string] => ['flags', 'snapshot', environment];
