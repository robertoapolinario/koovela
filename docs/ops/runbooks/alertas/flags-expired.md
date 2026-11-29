# FlagsExpired — feature flag vencida

**Severidade**: aviso · **Fonte**: `infra/observability/alerts/audit.yml` (spec 004, T059)

## O que significa

Uma flag de liberação passou da data de remoção (`remove_by` no `packages/contracts/flags/flags.yaml`). Depois
de 30 dias vencida, o `pnpm flags:check` faz falhar todo PR que toca o código dela (REQ-FLG-014, SC-007).

## Primeiros 10 minutos

1. `pnpm koovela flags hygiene` lista as vencidas e as sem uso.
2. Funcionalidade já liberada para todos: remova a flag do código e do `flags.yaml` (o `core` marca `removed` no deploy).
3. Ainda em liberação gradual: renove `remove_by` no `flags.yaml` com a justificativa no PR.

## Resolver e registrar

- Confirme na G09 o estado `removed` (ou a nova data) e que o alerta saiu.
