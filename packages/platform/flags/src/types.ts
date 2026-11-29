/** Tipos das feature flags (spec 004; packages/contracts/flags/flags.schema.json e data-model.md §3). */
export type FlagType = 'release' | 'kill_switch' | 'ops';
export type Environment = 'staging' | 'production' | 'local' | 'test';

export interface FlagDefinition {
  readonly description: string;
  readonly owner: string;
  readonly type: FlagType;
  readonly safe_value: boolean;
  readonly client: boolean;
  readonly remove_by?: string;
  readonly spec?: string;
}

/** Regra de um ambiente (data-model.md `backoffice_feature_flag_version.config`). */
export interface FlagConfig {
  readonly default: boolean;
  /** Interruptor de emergência desligado: a funcionalidade para em todos os tenants. */
  readonly kill_switch_off?: boolean;
  readonly exclude?: readonly string[];
  readonly include?: readonly string[];
  readonly verticals?: readonly string[];
  /** Em centésimos de ponto percentual (0–10000). */
  readonly percentage?: number;
  /** Troca a cada "re-sortear"; muda os grupos da porcentagem. */
  readonly salt?: string;
}

export interface EvaluationContext {
  /** Tenant ativo (equipe) ou do estabelecimento da página (consumidor). Nunca vindo do cliente. */
  readonly tenantId?: string | null | undefined;
  readonly vertical?: string | null | undefined;
}

/** Snapshot publicado pelo `backoffice` no Redis (`flags:snapshot:<env>`). */
export interface FlagSnapshot {
  readonly version: string;
  readonly environment: string;
  readonly flags: Readonly<Record<string, { readonly type: FlagType; readonly safe_value: boolean; readonly client: boolean; readonly state: string; readonly config: FlagConfig }>>;
}
