# Telas novas da spec 012 e estado no protótipo

Protótipo: Figma `uHnkbY8CjhyvGU31WrpKN0`. Registro das três telas novas listadas em `specs/012-pagamentos-split/plan.md` (§Riscos e pendências) que nasceram sem código no protótipo original.

## Com quadro já criado no Figma

| Tela | Código | Localização no Figma | Onde está no código |
|---|---|---|---|
| Conciliação: fila de divergências (Gestão, Finanças) | `G28` | Quadro `G28 · Conciliação: divergências` criado na página **D4 · Back-office, BI e Parceiros** (nó `196:4089`, ligado ao menu lateral `nav/Conciliação`) | `apps/admin-web/app/routes/payments-reconciliation.tsx` |

## Ainda sem quadro próprio no protótipo

As telas abaixo ainda não têm frame próprio no Figma e precisam de desenho antes da revisão final da interface (CONST XI):

| Tela | Tarefa | Base no protótipo | Situação no código |
|---|---|---|---|
| Cadastro de recebedor do colaborador | `T019` | O05 (dados bancários do negócio) | Rota web existente em `apps/tenant-web/app/routes/pro/profile-payee.tsx` (KD7, ligação SDK pendente de atualização do teste stub em `onboarding-payee.spec.ts`); tela mobile implementada em `apps/pro-mobile/app/profile/payee.tsx` (pendente de desenho próprio no Figma) |
| Pagamento de pedido do restante/diferença (consumidor web e mobile) | `T082` | W13 / C11 (checkout) | Implementado em `apps/consumer-web/app/routes/pagamento-pedido.tsx` (`/pagamento-pedido/:requestId`) e `apps/consumer-mobile/app/booking/payment-request/[id].tsx`; pendente de quadro próprio no Figma |
| Saldo de sessões de pacotes no perfil do consumidor | `T058` | Perfil do consumidor (M1 / D1) | Pendente (issue #92). Precisa de uma projeção global dos saldos; na v1, o saldo aparece na página de cada estabelecimento |
