# Runbook: Alertas de notificações multicanal (011)

## NotificationProviderFailureRateHigh
- **Sintoma**: taxa de falha > 10% em 5 min para um provedor.
- **Ação**: verificar se o failover automático (`provider-failover.ts`) ativou o provedor secundário; checar status do provedor (Resend/SMS/Push) e credenciais no Vault.

## NotificationConfirmationLatencyHigh / NotificationReminderLatencyHigh
- **Sintoma**: latência p95 acima de 1 min (confirmação) ou 2 min (lembrete).
- **Ação**: verificar fila `notification` no RabbitMQ, workers de envio e latência dos provedores externos.

## NotificationSmsDailyLimitReached
- **Sintoma**: tenant atingiu o limite diário de SMS (`notification_limit.daily_max`).
- **Ação**: mensagens não urgentes são adiadas ou trocadas de canal automaticamente; confirmar no back-office (`apps/admin-web/app/routes/notifications/limits.tsx`).
