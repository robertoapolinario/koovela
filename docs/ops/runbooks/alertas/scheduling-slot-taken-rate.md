# Alerta: SchedulingSlotTakenRateHigh

Dispara quando mais de 2% das tentativas de reserva são recusadas por `scheduling.slot_taken` após exibição recente (SC-005).

## Diagnóstico
1. Abrir o painel **Motor de agenda e disponibilidade** (`scheduling-engine.json`).
2. Conferir o painel **lag de invalidação p95** (meta `<= 5000 ms`) e a taxa de **cache hit %**.
3. Checar filas `scheduling.cache.invalidate.*` e `.dlq` no RabbitMQ caso eventos de alteração de escala/ocupação estejam atrasados.
4. Verificar saúde do `workers` e consumo do relé `scheduling_outbox`.
