# Telas da spec 016 sem quadro no protótipo

Protótipo: Figma `uHnkbY8CjhyvGU31WrpKN0`.

## Com quadro criado e aprovado em 26/12/2026

| Tela | Código | Nó no Figma | Onde está no código |
|---|---|---|---|
| Fila de moderação (Gestão) | `G30` | `203:12891` | `apps/admin-web/app/routes/moderation/queue.tsx` |
| Termos e limites da triagem (Gestão) | `G31` | `203:13181` | `apps/admin-web/app/routes/moderation/terms.tsx` |
| Denúncia de avaliação (painel) | `P24` | `202:16956` e `202:17208` | `apps/tenant-web/app/components/reviews/ReportDialog.tsx` |

## Ainda sem quadro

| Tela | Base no protótipo | Situação no código |
|---|---|---|
| Denúncia no app do colaborador | K05 | Não implementada: precisa de desenho. No painel web, o colaborador já denuncia |
| Botão que leva à Central de avisos no app do consumidor | C16 e início do app | A Central existe (`apps/consumer-mobile/app/avisos.tsx`), mas nenhum botão leva a ela |
| Atalho "Termos e limites" na G30 | G30 | Implementado como link simples, porque o quadro não mostra como chegar à G31 |
