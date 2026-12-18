# Alerta: PaymentsSplitFailure

Um pagamento aprovado não teve o split calculado ou gravado nos últimos 15 minutos (spec 012, SC-001: a soma das partes do split é sempre igual ao líquido).

1. Nos logs do `core` (Loki, `service="core"`), procurar o erro da transação de aprovação pelo `correlation_id`. O log não traz dados do consumidor nem do cartão.
2. A transação desfaz a aprovação quando o split falha: o pagamento continua `pending` e o PSP reenvia o webhook. Conferir em `payments_payment` se o estado ficou preso.
3. Causas comuns: versão de taxas ausente para o tenant (`payments_fee_config_version`), regra de comissão da etapa inválida (spec 016) ou recebedor do profissional sem cadastro.
4. Depois de corrigir a causa, reprocessar o webhook pelo painel do PSP (sandbox no dev) e confirmar o split em `payments_split_part`.
