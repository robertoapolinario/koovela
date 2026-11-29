# MigrationRunStalled — execução de migração sem heartbeat há mais de 15 min

**Severidade**: crítico · **Fonte**: `infra/observability/alerts/tenancy.yml` · **Spec**: 002 (REQ-TEN-035, REQ-TEN-053)

## O que significa

Há uma execução `running` cujo `heartbeat_at` não muda há 15 min. O heartbeat avança a cada tenant concluído, e cada tenant tem tempo limite de 5 min. Ou o processo do executor morreu, ou está preso (trava de metadados no MySQL, rede).

## Primeiros 10 minutos

1. A execução: `SELECT HEX(run_id), kind, started_by, started_at, heartbeat_at, succeeded, failed, pending FROM koovela_platform.tenancy_migration_run WHERE status = 'running';`
2. O processo ainda existe? No host: `docker ps --filter name=migrate`. O deploy também mostra o passo em `journalctl -u koovela-deploy` ou no job do GitHub.
3. Trava no MySQL: `SELECT * FROM performance_schema.metadata_locks WHERE OBJECT_SCHEMA LIKE 't\_%' AND LOCK_STATUS = 'PENDING';` e `SHOW PROCESSLIST;`. Uma transação longa de aplicação segurando a tabela bloqueia até `ALGORITHM=INSTANT`.

## Resolver e registrar

- Processo morto: a trava `koovela:migration:<env>` some com a conexão. A próxima execução fecha a linha antiga como `failed` e segue. Rode de novo: `pnpm koovela migrate` (os passos são idempotentes).
- Processo preso numa trava de metadados: encerre a transação que segura a tabela (`KILL <id>`, com o dono do domínio) e deixe o executor seguir. Não mate o executor no meio de um `ALTER`.
