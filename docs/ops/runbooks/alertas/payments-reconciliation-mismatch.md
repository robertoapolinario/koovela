# Alertas: PaymentsReconciliationMismatch e PaymentsReconciliationIssueStale

A conciliação diária comparou os pagamentos, estornos e chargebacks do dia anterior com o extrato do PSP e encontrou diferença (spec 012, SC-005). `PaymentsReconciliationIssueStale` dispara quando uma divergência fica aberta por mais de 2 dias úteis. A contagem pula sábado e domingo, mas não feriados, porque a plataforma ainda não tem calendário de feriados. Perto de um feriado, o alerta pode disparar um dia antes.

1. Identificar o tenant afetado pelos eventos `payments.reconciliation.mismatch.v1` ou pelos logs da rodada diária da conciliação (os alertas não carregam o rótulo `tenant_id` por design/CONST IV) e abrir a fila na Gestão, tela G28 (Finanças, Conciliação), filtrando por esse tenant. Só o perfil Financeiro/Ops abre a fila.
2. Para cada divergência, comparar o esperado e o valor do extrato:
   - `missing_in_psp` ou `refund_missing_in_psp`: o PSP não registrou o lançamento. Abrir chamado no PSP com a referência.
   - `missing_locally`, `refund_missing_locally` ou `chargeback_missing_locally`: o webhook não chegou. Reprocessar pelo painel do PSP.
   - `amount_mismatch`, `refund_amount_mismatch` ou `fee_mismatch`: conferir a tabela de taxas vigente do PSP e a versão de taxas do tenant.
3. Encerrar a divergência na G28 com a justificativa (mínimo de 10 caracteres). O encerramento fica na trilha de auditoria.
4. A rodada diária só roda com PSP real configurado; com o provedor de teste ela não acontece.
