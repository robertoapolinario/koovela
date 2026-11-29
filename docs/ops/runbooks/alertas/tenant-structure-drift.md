# TenantStructureDrift — estrutura de schema diferente da versão registrada

**Severidade**: aviso · **Fonte**: `infra/observability/alerts/tenancy.yml` · **Spec**: 002 (REQ-TEN-054; T081)

## O que significa

A verificação diária (job `verify` do `tenancy` no `workers`) achou tabela de tenant cuja estrutura não é a da versão registrada no `_migrations`. Desvios de versão e de permissão ela corrige sozinha. Os de estrutura, não: alguém mexeu no schema fora do executor, ou uma migração foi aplicada pela metade.

## Primeiros 10 minutos

1. Os desvios, sob demanda: `pnpm koovela tenant verify` (lista `tenant · tipo · domínio vN: tabelas`). O log do `workers` tem as mesmas linhas (`tarefa periódica`, job `verify`).
2. Compare a tabela do tenant com a referência: `SHOW CREATE TABLE t_<hex32>.<tabela>;` e `SHOW CREATE TABLE koovela_verify_<domínio>_v<n>.<tabela>;`.
3. Procure a origem: execução de migração com falha nesse tenant (`tenant-migration-pending.md`) ou alteração manual (auditoria de acesso ao banco).

## Resolver e registrar

- Alteração manual: desfaça com uma migração corretiva pelo executor (nunca à mão), passando pelo portão do PR.
- Migração pela metade: `pnpm koovela migrate --reprocess <run_id>`.
- Registre a causa em `docs/ops/`. O alerta some na próxima verificação sem desvio.
