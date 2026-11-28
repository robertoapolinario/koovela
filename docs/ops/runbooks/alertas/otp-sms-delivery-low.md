# OtpSmsDeliveryLow — entrega do SMS de OTP abaixo de 90%

**Severidade**: crítico · **Fonte**: `infra/observability/alerts/identity.yml` · **Spec**: 003 (REQ-IDN-013; edge case "SMS que não chega")

## O que significa

Na última hora, menos de 90% dos SMS com status informado pelo webhook do provedor (`POST /v1/webhooks/sms/delivery`) foram entregues. Consumidores não conseguem entrar; após 3 falhas, a tela mostra o contato do suporte.

## Primeiros 10 minutos

1. Página de status do provedor primário (`SMS_PRIMARY`). Se ele está degradado, o alternativo (`SMS_FALLBACK`) só entra quando o envio falha, não quando a entrega falha.
2. Erros de envio por provedor no log do `workers` (`msg: sms`, `ok: false`), sem número nem texto.
3. Confirme que o webhook está chegando: `identity_otp_sms_delivery_total` parado também indica webhook quebrado (segredo `SMS_WEBHOOK_SECRET` trocado no provedor).

## Resolver e registrar

- Provedor primário degradado: troque `SMS_PRIMARY` e `SMS_FALLBACK` (deploy de configuração) até a normalização.
- Operadora específica: abra chamado no provedor com os horários (sem números de clientes).
- Registre o incidente em `docs/ops/`.
