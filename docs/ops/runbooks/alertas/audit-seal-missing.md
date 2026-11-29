# AuditSealMissing — selo diário não gravado

**Severidade**: crítico · **Fonte**: `infra/observability/alerts/audit.yml` (spec 004, T024)

## O que significa

A verificação diária não grava o selo no armazenamento externo com bucket lock (Cloudflare R2) há mais de
24 horas. Sem o selo, uma reescrita completa da cadeia por quem tem acesso ao banco não seria detectável
nesses dias (REQ-AUD-012).

## Primeiros 10 minutos

1. `pnpm koovela audit verify --date <dia>` mostra o status do selo do dia.
2. Confira as credenciais e a cota do R2 (`AUDIT_SEAL_*`; painel de uso gratuito da 001).
3. A tarefa tenta de novo a cada hora. Depois de corrigir, rode o `verify` do dia para gravar na hora.

## Resolver e registrar

- Confirme o selo `written` em `GET /v1/admin/audit/seals` e registre o incidente em `docs/ops/`.
