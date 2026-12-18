# Runbook: divergência na conciliação de pagamentos

Spec 012, US7 (REQ-PAG-072, SC-005). A meta é ter alerta no mesmo dia para toda divergência e nenhuma divergência aberta por mais de 2 dias úteis.

## Como funciona

- Todo dia, o job `reconciliationDailyJob` do `workers` compara, para cada tenant, os pagamentos, estornos e chargebacks do dia anterior com o extrato do PSP (`PaymentProvider.getStatement`, com folga de 1 dia nas bordas).
- Cada diferença vira uma linha em `payments_reconciliation_issue`. A chave única por rodada e tipo impede duplicar a mesma divergência. Cada diferença também publica `payments.reconciliation.mismatch.v1`.
- Rodar de novo no mesmo dia não duplica nada.
- O job só roda com PSP real configurado (veja `docs/ops/decisions/escolha-psp.md`).
- Os alertas `PaymentsReconciliationMismatch` e `PaymentsReconciliationIssueStale` estão em `infra/observability/alerts/payments.yml`. O painel é o "Pagamentos" no Grafana.

## Tipos de divergência e o que fazer

| Tipo | Significa | Ação |
|---|---|---|
| `missing_in_psp` | Pagamento aprovado na Koovela sem lançamento no extrato | Conferir no painel do PSP. Se o PSP não tem a cobrança, abrir chamado com a referência |
| `missing_locally` | Lançamento no extrato sem pagamento na Koovela | O webhook não chegou ou falhou. Reprocessar pelo painel do PSP e conferir `payments_psp_event` |
| `amount_mismatch` | Valor diferente entre a Koovela e o extrato | Conferir se houve captura parcial ou ajuste no PSP |
| `fee_mismatch` | Taxa do PSP diferente da prevista | Conferir a tabela de taxas vigente no contrato do PSP |
| `refund_missing_in_psp`, `refund_missing_locally`, `refund_amount_mismatch` | Mesmas situações, para estornos | Conferir o estorno no PSP e em `payments_refund` |
| `chargeback_missing_locally` | Chargeback no extrato sem registro na Koovela | Reprocessar o webhook de chargeback e conferir o prazo de defesa na G08 |

## Encerrar uma divergência

1. Abrir a fila na Gestão, tela **G28** (Finanças, Conciliação), informando o tenant. Só o perfil Financeiro/Ops tem acesso (`payments.reconciliation.read` e `payments.reconciliation.close`).
2. Registrar a justificativa, com no mínimo 10 caracteres, e encerrar. A divergência só fecha uma vez, e o encerramento fica na trilha de auditoria (`payments.reconciliation.close`).
3. Se a causa exigir correção no PSP ou nos dados, corrigir antes de encerrar e citar a correção na justificativa.

## Pendências conhecidas

A conciliação de repasses (payouts) depende do PSP real; ainda não há registro local de repasse (issue #92).
