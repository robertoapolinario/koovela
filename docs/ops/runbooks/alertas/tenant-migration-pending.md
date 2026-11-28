# TenantMigrationPending — tenant em `migration_pending` há mais de 30 min

**Severidade**: aviso · **Fonte**: `infra/observability/alerts/tenancy.yml` · **Spec**: 002 (REQ-TEN-033, REQ-TEN-053)

## O que significa

Uma execução de migração falhou em um ou mais tenants. Cada um ficou em `migration_pending`, e os outros seguiram (falha isolada). O tenant continua atendendo enquanto o atraso for de até 1 versão (gating, REQ-TEN-045). Com mais de 1 versão de atraso, ele é suspenso e o alerta `TenantSuspendedVersionLag` dispara.

## Primeiros 10 minutos

1. A execução e os tenants com falha (código e posição, sem dado de linha):
   `SELECT HEX(r.run_id), HEX(t.tenant_id), t.domain, t.version, t.error_code, t.error_detail FROM koovela_platform.tenancy_migration_tenant_result t JOIN koovela_platform.tenancy_migration_run r USING (run_id) WHERE t.result = 'failed' ORDER BY r.started_at DESC LIMIT 20;`
   Ou pela tela G03 (back-office, "Schemas").
2. O `error_code` diz a causa:
   - `migration_timeout`: passou de `MIGRATION_TENANT_TIMEOUT_MS` (5 min). Tabela grande demais para a fase; veja se a migração é `migrate` em lotes.
   - `er_dup_entry`, `er_no_referenced_row_2` e afins: dado do tenant conflita com a migração. O `error_detail` mostra a migração e o `errno`. Corrija com uma migração nova ou com o dono do domínio.
   - `er_lock_wait_timeout`, `econnreset`: contenção ou banco reiniciando. Normalmente basta reprocessar.
   - `migration_injected_failure`: falha injetada em teste (`--inject-failure-tenant`), só em local/test.

## Resolver e registrar

- Corrigida a causa, reprocesse só os pendentes: `pnpm koovela migrate --reprocess <run_id>` (o tenant volta a `active`).
- Sem correção possível no mesmo dia, avise o dono do domínio. A próxima versão desse domínio deixará o tenant com 2 versões de atraso e ele será suspenso.
