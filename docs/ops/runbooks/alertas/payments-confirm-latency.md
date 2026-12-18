# Alerta: PaymentsConfirmLatencyHigh

O p95 entre a aprovação no PSP e a confirmação gravada na Koovela passou de 10 segundos por 10 minutos (spec 012, SC-002).

1. Verificar a fila de webhooks do PSP: atraso de entrega ou reenvios em massa aparecem no painel do PSP e em `payments_webhook_event`.
2. Conferir no painel "Filas" se o `outbox` de pagamentos e o consumidor `payments.payment.approved.v1` da agenda (009) estão em dia.
3. Verificar contenção no banco do tenant (`payments_payment` com `FOR UPDATE`) e o painel "Serviços" do `core`.
4. Se o PSP estiver instável, o interruptor `payments.checkout_kill` suspende novos checkouts e o pagamento no local continua disponível (runbook `interruptor-de-emergencia.md`).
