# Alerta: SchedulingConfirmLatencyHigh

A latência p95 do fluxo de confirmação (`POST /v1/consumer/appointments/{id}/confirm`) ultrapassou 300 ms por mais de 10 minutos.

1. Verificar bloqueios ou contenção em `scheduling_consumer_future_counter` e `scheduling_occupancy` nos logs de banco do `core`.
2. Conferir se a projeção `koovela_projections.scheduling_consumer_appointments_index` está respondendo dentro do SLA e se Redis (`idem:sched_appt:*`) está saudável.
3. Verificar se chamadas downstream (`policy`, `loyalty`, `workforce`) estão com timeout elevado.
