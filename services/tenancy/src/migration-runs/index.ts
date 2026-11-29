/** Execuções de migração multi-schema (spec 002, US2): apply, reprocess, rollback e plano. */
export * from './orchestrator.ts';
export * from './reprocess.ts';
export * from './rollback.ts';
export * from './contract-gate.ts';
export { InjectedMigrationFailure, MigrationTimeout, describeFailure } from './tenant-result.ts';
export * from './command.ts';
