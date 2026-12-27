# Telas da spec 014: quadros e diferenças

Protótipo: Figma `uHnkbY8CjhyvGU31WrpKN0`. Conferência das telas prontas com os quadros (T045).

## Com quadro criado e aprovado em 27/12/2026

| Tela | Código | Nó no Figma | Onde está no código |
|---|---|---|---|
| Fila de espera (app) | `C17` | `219:2186` | `apps/consumer-mobile/app/waitlist/index.tsx` |
| Vaga oferecida (app) | `C17` | `219:2275` | `apps/consumer-mobile/app/waitlist/index.tsx` |
| Fila de espera (web) | `W19` | `220:4035` | `apps/consumer-web/app/routes/fila.tsx` |
| Pergunta das ofertas na confirmação | `C12` e `W14` | seções `219:2185` e `220:4034` | `apps/consumer-mobile/app/appointments/[id].tsx` e `apps/consumer-web/app/offer-optin.tsx` |
| Ofertas por estabelecimento no perfil | `C18` e `W20` | seções `219:2185` e `220:4034` | `apps/consumer-mobile/app/perfil/notificacoes.tsx` e `apps/consumer-web/app/routes/perfil.notificacoes.tsx` |
| Fila e encaixe (painel) | `P07` | `220:14718` | `apps/tenant-web/app/routes/waitlist.tsx` |
| Horário ocioso (painel) | `P08` | `220:14975` | `apps/tenant-web/app/routes/idle-slots.tsx` |
| Horário ocioso em saúde (painel) | `P08` | `220:15298` | `apps/tenant-web/app/routes/idle-slots.tsx` |
| Limites do horário ocioso (Gestão) | `G29` | `220:20146` | `apps/admin-web/app/routes/idle-limits.tsx` |

## Diferenças entre a tela e o quadro

| Tela | Diferença | Motivo |
|---|---|---|
| `P08` | Botão para remover uma faixa e o texto "Sem faixa, a oferta vale para o dia todo" | O quadro só mostra como adicionar |
| `P08` | Aviso "As ofertas estão desligadas" antes de salvar a primeira regra | O quadro só mostra a regra ligada |
| `P08` | "Primeiro dia" e "Último dia" ao tocar em "Escolher datas" | O quadro não mostra o período aberto |
| `P08` | Taxa "Indisponível" quando pagamentos não responde, e a nota de que ela soma só o que foi retido | O quadro usa valores de exemplo |
| `G29` | Lista de versões sem o nome de quem mudou | A API só devolve o identificador da pessoa |
| `W20` | O restante da página segue a tela que já existia | O quadro novo cobre só a seção de ofertas |

## Ainda sem quadro

| Tela | Base no protótipo | Situação no código |
|---|---|---|
| Atalho para a fila em Meus agendamentos | `C11` e `W06` | Não implementado: nenhum quadro mostra onde fica. A fila abre pela escolha de horário e pelo aviso |
| Painel do negócio em tela de celular | `P07` e `P08` | A barra lateral do painel não se adapta a telas estreitas em nenhuma tela; não é da 014 |
