# AuditIngestDeadLetter — registro de auditoria na DLQ

**Severidade**: crítico · **Fonte**: `infra/observability/alerts/audit.yml` (spec 004, T021)

## O que significa

Um registro de auditoria foi recusado três vezes pelo ingestor e foi para `backoffice.audit.ingest.dlq`.
Ele **não está na trilha central**: é um furo na cobertura de 100% (REQ-AUD-001).

## Primeiros 10 minutos

1. Leia a mensagem na DLQ (console do RabbitMQ pelo túnel). O motivo da recusa está no log do `workers`
   (`registro de auditoria recusado`).
2. Motivo de formato (dado pessoal, tenant divergente do envelope): é defeito no domínio de origem. Abra
   incidente, corrija o domínio e republique a mensagem corrigida de volta para `audit.records`.
3. Motivo transitório (banco fora do ar): republique da DLQ para a fila; o ingestor deduplica por `audit_id`.
4. Nunca descarte mensagem da DLQ da trilha sem registro em `docs/ops/decisions/`.

## Resolver e registrar

- Confirme a DLQ vazia e o registro na G10 (filtro por `correlation_id`). Registre o incidente em `docs/ops/`.
