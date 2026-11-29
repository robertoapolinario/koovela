# AuditIngestLagHigh — trilha de auditoria atrasada

**Severidade**: aviso · **Fonte**: `infra/observability/alerts/audit.yml` (spec 004, T021)

## O que significa

A trilha central (`backoffice_audit_log`) está mais de 2 minutos atrás das ações no p95 (meta: 30 s). Os
registros estão no outbox de cada domínio e não se perdem; o atraso é de entrega.

## Primeiros 10 minutos

1. Painel **Auditoria e flags**: atraso do ingestor; painel **Queues**: fila `backoffice.audit.ingest`.
2. Fila crescendo e consumidor parado: veja o `workers` no Loki (`{service="workers"} |= "audit"`) e reinicie se travado.
3. Fila vazia e atraso alto: o relay de algum domínio parou (`<domínio>_outbox` com `published_at` nulo crescendo).
4. Para investigação urgente enquanto isso, o registro já está no outbox do domínio de origem.

## Resolver e registrar

- Confirme que o atraso voltou abaixo de 30 s e registre o incidente (início, fim, causa) em `docs/ops/`.
