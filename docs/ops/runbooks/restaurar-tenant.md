# Restaurar um tenant

**Spec**: 002 (REQ-TEN-055, SC-006: até 4 h; research R10) · **Onde**: host de dados (`db-stg-01` / `db-prod-01`)

Restaura um único tenant para um instante escolhido, num espaço separado `r_<hex32>_<ts>`, sem tocar no espaço em uso nem nos outros tenants. A troca só acontece com aprovação registrada.

## Antes de começar

- Imagens do release em uso, por digest (do `release.json`): `MIGRATE_IMAGE` (`…/migrate@sha256:…`) e `RESTORE_TOOLS_IMAGE` (`…/restore-tools@sha256:…`).
- `KOOVELA_OPERATOR`: o seu id técnico (nunca e-mail).
- O instante, com fuso: por exemplo `2026-12-01T13:37:00-03:00`. Precisa ter backup diário anterior e binlog até ele (35 dias de retenção).

## 1. Restaurar num espaço separado

```bash
export MIGRATE_IMAGE=… RESTORE_TOOLS_IMAGE=… KOOVELA_OPERATOR=sre-<você>
sudo -E /opt/koovela/infra/host/restore/restore-tenant.sh restore <tenant_id> "2026-12-01T13:37:00-03:00"
```

O script:
1. escolhe o snapshot diário mais recente anterior ao instante (restic: OCI, ou R2 se a OCI falhar) e restaura só ele;
2. sobe um MySQL temporário (`restore-tools`) na rede do banco e carrega só o schema do tenant;
3. reaplica os binlogs do principal até o instante (`mysqlbinlog --database --stop-datetime`);
4. copia para `r_<hex32>_<ts>` no principal e aplica as migrações que faltam até a versão atual;
5. imprime o `restore_id` e o tempo gasto. O MySQL temporário e o dump saem no fim.

## 2. Conferir

Compare `r_<hex32>_<ts>` com o que o cliente espera (contagens, últimos registros), sem copiar dado pessoal para fora do banco. A restauração fica em `ready_for_review`.

## 3. Aprovar e trocar (ou descartar)

```bash
sudo -E /opt/koovela/infra/host/restore/restore-tenant.sh approve <restore_id> "pedido do cliente: restaurar 01/12 13:37"
# ou
sudo -E /opt/koovela/infra/host/restore/restore-tenant.sh discard <restore_id>
```

A aprovação fica em `ops_action_log` (`restore_approve`). O tenant fica suspenso por instantes (motivo `restore`), as tabelas trocam num único `RENAME TABLE` atômico (o conteúdo anterior vai para `o_<hex32>_<ts>`), os grants são reaplicados e o tenant volta a `active`. Se ele tinha outro motivo de suspensão aberto, continua suspenso por ele.

## 4. Depois

- As cópias `r_*` e `o_*` são removidas pelo job diário do `workers` 7 dias depois da troca ou do descarte. Nada mais apaga schema.
- Registre o tempo total (pedido → troca) em `docs/ops/decisions/`. Meta: até 4 horas.

## Ensaio em staging

Registro do ensaio (SC-006): *pendente* — a fazer em staging com um tenant sintético (`tenant seed`), apagando dados depois de um instante marcado e restaurando para ele.
