# Runbook: Agenda não atualiza (spec 009)

**Alvo:** Stream SSE `/v1/tenant/agenda/stream`, cache de horários livres (`Redis`) e relay da outbox de `scheduling`.

## 1. Quando acionar
- Recepção, gerente ou profissional relata que novos agendamentos, remarcações ou cancelamentos só aparecem após recarregar a página.
- Queda no número de conexões SSE ativas ou atraso no consumo de filas de `scheduling.events`.

## 2. Triagem imediata (somente leitura)
1. **Conferir o stream SSE no gateway e no `core`:**
   - Verificar nos logs estruturados (`{service="gateway"} |= "/v1/tenant/agenda/stream"`) se há `502`/`504`, `timeout` ou desconexões em loop (proxy/Cloudflare encerrando conexões ociosas).
   - Confirmar se o `core` está enviando keep-alive (`: ping`) a cada 15 s.
2. **Conferir múltiplas réplicas de `core`:**
   - Hoje o barramento SSE (`services/scheduling/src/agenda/stream.ts`) é em memória do processo. Se uma gravação caiu na réplica A e o cliente está conectado na réplica B, o evento só chega após polling/reload.
3. **Conferir cache Redis e invalidação:**
   - Verificar saúde do Redis e se o consumidor de invalidação de `scheduling` está drenando sem erro na DLQ.
4. **Conferir outbox e `workers`:**
   - Verificar se `scheduling_outbox` está com `published_at IS NULL` acumulado nos schemas `t_<hex32>` afetados (sem nunca expor PII em log).
   - Conferir se os jobs periódicos do `workers` não estão travados por esgotamento de pool de conexões.

## 3. Causas prováveis e mitigação
- **Proxy encerrando SSE por ociosidade:** confirmar cabeçalhos `cache-control: no-cache`, `connection: keep-alive` e ausência de buffering no proxy reverso para `/v1/tenant/agenda/stream`.
- **Outbox parada:** inspecionar logs do `workers` (`relay`), checar saúde do RabbitMQ e reiniciar o `workers` se a conexão AMQP tiver caído sem reconectar.
- **Falha no Redis (cache desatualizado):** se o Redis estiver indisponível ou lento, a leitura de disponibilidade degrada para o banco; restaurar o Redis e acompanhar a limpeza das chaves de cache.
- **Deadlock em confirmação concorrente (`ER_LOCK_DEADLOCK`):** verificar `services/scheduling/src/appointments/counters.ts` — o contador `scheduling_consumer_future_counter` deve adquirir lock exclusivo com `INSERT ... ON DUPLICATE KEY UPDATE` (nunca `INSERT IGNORE` seguido de `SELECT ... FOR UPDATE`).

## 4. Depois
- Confirmar com uma reserva de teste em staging/dev (ou acompanhamento passivo em produção) que o evento `agenda_changed` volta a chegar em tempo real.
- Registrar início, fim, causa e impacto em `docs/ops/decisions/`.
