# SMS do código não chega (spec 003; REQ-IDN-010..013)

**Sinais**: alerta `OtpSmsDeliveryLow` (entrega < meta em 15 min), chamados de "não recebi o código", painel
Grafana **Identity** › "Taxa de entrega do SMS" caindo, ou `OtpSmsSpendAboveBudget` (envio travado pelo teto).

## Diagnóstico

1. **Painel Identity**: compare "Pedidos de OTP por resultado" com "SMS enviados por provedor".
   - muitos `rate_limited`/`turnstile_required` → limite anti-abuso agindo (veja o passo 4);
   - pedidos aceitos, mas poucos enviados → fila `identity.otp.send` parada (painel **Queues**, DLQ `identity.otp.send.dlq`);
   - enviados, mas entrega baixa → provedor ou operadora.
2. **Fila**: se houver mensagens na DLQ, veja o erro no Loki (`{service="workers"} |= "otp"`); os logs não têm o número
   nem o código, só `challenge_id`.
3. **Provedor**: abra o status do provedor de SMS. Falha geral → acione o failover (troque `SMS_PROVIDER` para o
   secundário e reinicie o `workers`, conforme `rotacao-de-segredos.md` para a credencial).
4. **Teto de gasto**: com `OtpSmsSpendAboveBudget`, o envio para no teto diário. Não suba o teto sem entender o motivo
   (ataque de bombardeio de SMS costuma aparecer como pico de `accepted` vindo de poucos prefixos). Para subir, ajuste a
   configuração do teto e registre a decisão em `docs/ops/decisions/`.

## Atendimento à pessoa

- Peça que confira o número e aguarde 60 s para reenviar; depois de 3 falhas de entrega a tela já oferece o suporte.
- **Nunca** dite um código por telefone ou chat, nem leia o código no banco (ele está cifrado e não deve ser aberto).

## Depois

Registre o incidente (início, fim, causa, quantas pessoas afetadas) em `docs/ops/decisions/`.
