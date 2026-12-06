# Runbook: Reserva dupla suspeita

**Alvo:** Invariante I (`Agenda é verdade: zero reserva dupla`), métrica `scheduling_double_booking_detected_total` e evento `scheduling.double_booking.detected.v1`.

## 1. Quando acionar
- Alerta crítico `SchedulingDoubleBookingDetected` ou relato operacional de dois agendamentos ativos no mesmo profissional/recurso em janela sobreposta.

## 2. Triagem imediata (somente leitura)
1. Obter no evento ou métrica apenas os IDs envolvidos (`tenant_id`, `target_kind`, `target_id`, `occupancy_ids`, `overlap_start`, `overlap_end`) — **nunca logar PII**.
2. Inspecionar as ocupações no schema do tenant (`t_<hex32>`):
   ```sql
   SELECT occupancy_id, parent_occupancy_id, professional_id, resource_id,
          protected_start, protected_end, kind, origin, released_at, created_at
   FROM scheduling_occupancy
   WHERE released_at IS NULL
     AND (professional_id = UNHEX(REPLACE('<target_id>', '-', ''))
          OR resource_id = UNHEX(REPLACE('<target_id>', '-', '')))
     AND protected_end > '<overlap_start>'
     AND protected_start < '<overlap_end>';
   ```
3. Verificar células correspondentes em `scheduling_occupancy_cell` e `scheduling_resource_cell` (e partições cobrindo o intervalo).

## 3. Causas prováveis e mitigação
- **Partição futura ausente ou célula órfã**: rodar job de manutenção `orphan-cells-check` e verificar com o `migrator` se todas as partições mensais até `+15 meses` existem (`ensureFuturePartitions`).
- **Mudança fora do motor padrão**: auditar logs estruturados com `correlation_id` das duas criações e verificar se o Redis lock + transação SQL atuaram normalmente.
- **Resolução de atendimento**: nunca apagar registro definitivo histórico; coordenar com suporte (`support_session` justificada) e estabelecimento a remarcação ou cancelamento via fluxo da spec 009.
