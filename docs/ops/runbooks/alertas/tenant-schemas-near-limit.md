# TenantSchemasNearLimit — schemas de tenant acima de 80% do limite

**Severidade**: aviso · **Fonte**: `infra/observability/alerts/tenancy.yml` · **Spec**: 002 (REQ-TEN-053; research R11)

## O que significa

O número de schemas `t_*` na instância passou de 80% de `TENANT_SCHEMA_LIMIT` (1.000 por padrão), por mais de 1 hora. Com muitos schemas, os caches de tabela (`table_open_cache`, `table_definition_cache`) e os descritores de arquivo degradam o MySQL inteiro, não um tenant.

## Primeiros 10 minutos

1. Painel Grafana "Tenancy", painel "Schemas × limite operacional": confirme a tendência.
2. Pressão no MySQL: `SHOW GLOBAL STATUS LIKE 'Opened_tables';` (crescendo rápido = cache pequeno) e `SHOW GLOBAL STATUS LIKE 'Open_files';` contra `open_files_limit`.
3. Tenants arquivados ainda ocupam schema: `SELECT state, COUNT(*) FROM koovela_platform.tenancy_tenant GROUP BY state;`.

## Resolver e registrar

- Curto prazo: ajuste `table_open_cache`, `table_definition_cache` e `innodb_open_files` (infra/compose/db-host.yml) dentro da memória do host, e reinicie em janela.
- Médio prazo: decisão de capacidade (segunda instância de banco ou novo limite) registrada em `docs/ops/decisions/`, com o teste de carga de 1.000 tenants (T086) como base.
