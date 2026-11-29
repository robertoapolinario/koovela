# TenantProvisioningSlow — p95 do provisionamento acima de 2 minutos

**Severidade**: aviso · **Fonte**: `infra/observability/alerts/tenancy.yml` · **Spec**: 002 (REQ-TEN-020, SC-001)

## O que significa

Na última hora, 5% ou mais dos provisionamentos levaram mais de 2 minutos de `started_at` a `finished_at`.

## Primeiros 10 minutos

1. Painel do MySQL: conexões, `Threads_running`, bloqueios de metadados (`performance_schema.metadata_locks`) e disco.
2. Migração em andamento ao mesmo tempo? `SELECT * FROM koovela_platform.tenancy_migration_run WHERE status = 'running';` (DDL em centenas de schemas compete com o provisionamento).
3. Fila `tenancy.provisioning` no RabbitMQ: mensagens acumuladas indicam `workers` sem fôlego.
4. A baseline cresceu? `jq '.[].tables | length' infra/migrations/baselines/baselines.json` na versão em uso.

## Resolver e registrar

- Se a causa for uma migração em andamento, o alerta some sozinho depois dela; registre a coincidência.
- Se for persistente, abra uma tarefa para revisar a baseline ou o paralelismo do `workers`.
