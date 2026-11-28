# MigrationCanaryFailed — o canário da última execução de migração falhou

**Severidade**: crítico · **Fonte**: `infra/observability/alerts/tenancy.yml` · **Spec**: 002 (REQ-TEN-034, REQ-TEN-053)

## O que significa

A execução aplicou a migração primeiro no grupo canário (5% dos tenants ativos, mínimo 1) e algum deles falhou. Nada rodou nos demais (`status = canary_failed`). O `koovela-deploy` parou o release antes da troca de versão: os processos seguem na versão anterior, que funciona com o schema dos tenants.

## Primeiros 10 minutos

1. A execução e a falha:
   `SELECT HEX(run_id), status, canary_size, failed, pending, started_by FROM koovela_platform.tenancy_migration_run ORDER BY started_at DESC LIMIT 1;`
   `SELECT HEX(tenant_id), domain, version, error_code, error_detail FROM koovela_platform.tenancy_migration_tenant_result WHERE run_id = UNHEX('<run_id>') AND result = 'failed';`
2. O tenant do canário com falha está em `migration_pending`: veja `tenant-migration-pending.md` para ler o `error_code`.
3. Uma falha no canário quase sempre é da migração, não do tenant. Reproduza local: `pnpm koovela tenant seed --count 3 && pnpm koovela migrate`.

## Resolver e registrar

- Corrija a migração num PR novo (uma migração aplicada nunca muda: crie outra). O portão `migrações novas × 3 tenants sintéticos` do PR tem que passar.
- Para desfazer o que o canário aplicou: `pnpm koovela migrate --rollback <run_id>` (recusado se houver `contract`).
- O alerta some quando a próxima execução terminar.
