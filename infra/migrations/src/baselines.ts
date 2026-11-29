import data from '../baselines/baselines.json' with { type: 'json' };
import type { Baseline } from './baseline.ts';

/**
 * Baselines versionadas (research R5), importadas de forma estática para entrarem no bundle do
 * `workers` (tools/build/bundle.ts), que provisiona tenants sem os arquivos de migração.
 */
export const BASELINES: readonly Baseline[] = data as unknown as Baseline[];
