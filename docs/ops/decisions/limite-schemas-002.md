# Limite prático de schemas por instância MySQL — Spec 002 (T086 / R11)

**Data**: 2026-12-11 · **Ambiente**: staging (`db-stg-01`, OCI Ampere ARM64, 11 GiB RAM, 96 GB disco) · **MySQL**: `8.4.11`

## Configuração testada (`infra/compose/db-host.yml`)

- Limite do contêiner `mysql`: **`6 GiB`** (`deploy.resources.limits.memory: 6g`)
- `innodb_buffer_pool_size = 2G`
- `table_open_cache = 8000`
- `table_definition_cache = 20000`
- `innodb_open_files = 20000`
- `open_files_limit = 65535`

## Observações empíricas com 1.002 tenants ativos

- **Disco**: crescimento de ~`16,6 GiB` (`9,4 GiB` → `26 GiB` usados em `/dev/sda1`, 27% de 96 GiB) para 1.002 schemas sintéticos (~45–50 mil tablespaces InnoDB).
- **Operação normal e migração em massa**: com 1.002 schemas ativos, o consumo total da VM ficou em `6,9 GiB / 11 GiB` e `migrate --domain scheduling` executou nos 1.002 tenants em **27,3 s** sem erros.
- **Varredura completa (`tenant verify` nos 1.002 schemas)**:
  - Ao abrir tabelas/metadados de todos os 1.002 schemas em sequência contínua, o processo `mysqld` atingiu `anon-rss: 6.243.888 kB` (~`5,95 GiB`) e foi encerrado pelo cgroup de memória (`CONSTRAINT_MEMCG`, limite `6g`) após `1 min 27 s` (`PROTOCOL_CONNECTION_LOST`), reiniciando automaticamente pelo Docker (`RestartCount=1`).
  - Causa: `table_definition_cache=20000` + `innodb_open_files=20000` permitem que o dicionário InnoDB em memória cresça além da margem de `4 GiB` que sobra acima do `innodb_buffer_pool_size=2G` quando uma tarefa administrativa percorre todos os schemas de uma só vez.

## Decisão operacional

1. **Até ~500 tenants por instância** com limite `6g`: margem confortável para operação, migrações e `tenant verify`.
2. **Para suportar 1.000 tenants na mesma instância** (sem OOM em varredura completa):
   - reduzir `table_definition_cache` e `innodb_open_files` para `4000`–`6000` (ou elevar o limite de memória do contêiner MySQL para `8g`–`10g` em produção, onde a VM de dados tem mais RAM); e
   - paginar/limitar concorrência do `tenant verify` em lotes com pausa curta entre lotes.
3. **Gatilho de sharding (2ª instância MySQL)**: planejar antes de atingir **800–1.000 tenants ativos** em produção (mantendo folga para `tenant verify`, dumps e crash recovery rápido).
