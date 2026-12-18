# Escolha do PSP (spec 012, T062)

**Situação: pendente.** A escolha é comercial e fica com o Roberto (D07 do DF; research R2 da spec 012). Até ela, o código usa só o adaptador `fake` (`FakePaymentProvider`) atrás da interface `PaymentProvider`, e a tarefa T010 (adaptador real e sandbox) segue aberta na issue #92.

## Critérios obrigatórios (REQ-PAG-002)

O PSP escolhido precisa suportar todos os itens abaixo:

| Critério | Onde a Koovela usa |
|---|---|
| Pix com QR, copia e cola e expiração | Checkout (US2) |
| Cartão de crédito com tokenização no próprio PSP | Checkout e cartões salvos (REQ-PAG-003: dado de cartão nunca passa pela Koovela) |
| Split com várias partes | Estabelecimento, Koovela e colaborador (US3) |
| Cadastro e verificação (KYC) de recebedores | Recebedor do estabelecimento e do colaborador (US1) |
| **Recebedor pessoa física para colaborador CLT** | Comissão repassada no split a todos os colaboradores (PEN-14 resolvido). O enquadramento do CLT ainda precisa ser validado com contador e jurídico |
| Estorno total e parcial | Estorno manual e devoluções da política (US6) |
| Notificação de chargeback | Fluxo de chargeback (US6) |
| Extrato para conciliação | Conciliação diária (US7, `PaymentProvider.getStatement`) |
| Repasse aos recebedores | Repasses e conciliação de repasses (pendente do PSP) |

## Critérios de comparação (research R2)

Entre os PSPs que atendem a todos os itens obrigatórios, a comparação considera:

- custo por transação (Pix e cartão);
- prazo de liquidação;
- ambiente sandbox para dev e CI.

## O que muda quando o PSP for escolhido

1. Implementar o adaptador real e o sandbox em `packages/platform/payments` (T010).
2. Ligar a conciliação diária: hoje `reconciliationDailyJob` não roda sem um provedor real configurado, para não gerar alerta falso com o `fake`.
3. Fazer a conciliação de repasses (payouts).
4. Executar o quickstart da 012 no ambiente dev com o sandbox do PSP (T063).
