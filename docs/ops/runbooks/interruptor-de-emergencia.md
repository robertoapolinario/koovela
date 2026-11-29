# Interruptor de emergência (spec 004; REQ-FLG-001/005, SC-005)

**Quando**: uma funcionalidade protegida por flag `kill_switch` (ex.: `payments.checkout_kill`) está causando
dano em produção e precisa parar em **todos os tenants** sem deploy.

## Acionar (até 60 segundos para valer em todas as superfícies)

1. Back-office **G09 · Feature flags** → ambiente **Produção** → clique na flag.
2. Marque **"Desligar o interruptor de emergência"**, escreva a justificativa (o que quebrou, número do
   incidente) e clique em **"Ver tenants afetados"**.
3. **Salvar nova versão**. A borda pede o segundo fator se o último tiver mais de 5 minutos.
4. Confirme: painel **Auditoria e flags** mostra a anotação "interruptor …"; em até 5 s a borda passa a
   responder a flag desligada e, em até 50 s, web e apps buscam o novo valor.

Sem acesso ao back-office: `pnpm koovela flags simulate <chave> --tenants 10` não aciona nada, só simula; o
acionamento é sempre pela G09 (fica na trilha com antes e depois).

## Voltar

- G09 → histórico de versões → **"Voltar para a vN"** da versão anterior, com justificativa. A volta também
  fica na trilha (`reverted_from`).

## Depois

- Registre o incidente em `docs/ops/` (início, fim, causa, versão da flag) e abra a correção no PR.
