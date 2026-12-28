# Telas da spec 020 sem quadro no protótipo

Protótipo: Figma `uHnkbY8CjhyvGU31WrpKN0`.

## Com quadro

| Tela | Código | Nó no Figma | Onde está no código |
|---|---|---|---|
| Clientes (painel) | `P11` | `12:1535` | `apps/tenant-web/app/routes/clients.tsx` |
| Ficha do cliente (painel) | `P09` | `214:11063` | `apps/tenant-web/app/routes/clients-detail.tsx` |
| Autorização no balcão | `P10` | `214:11351` | `apps/tenant-web/app/routes/clients-consent.tsx` |
| Atendimento e anotação (Colaborador no computador) | `KD2` | `213:1942`, `213:2060` | `apps/tenant-web/app/components/care-note/`, no detalhe de `routes/pro/agenda.tsx` |
| Atendimento e anotação (app da equipe) | `K02` | `212:1191`, `212:1245`, `212:1331` | `apps/pro-mobile/app/(tabs)/agenda.tsx` e `app/agenda/care-note.tsx` |
| Anotações nas configurações | `P26` | `214:11453` | `apps/tenant-web/app/routes/settings-care-notes.tsx` |

## Ainda sem quadro

| Parte | Base no protótipo | Situação no código |
|---|---|---|
| Confirmação de identidade antes de exportar ou de liberar a leitura ao Gerente | P11 e P26 | Usa os componentes de formulário que o painel já tem (`apps/tenant-web/app/components/StepUp.tsx`), dentro da própria tela |
| Colunas Nível, Origem e Recorrentes da P11 | P11 | Não implementadas: dependem de dados de outras specs |
| Nome de quem criou o alerta | K02, KD2 e P09 | A tela mostra a data; o servidor ainda não devolve o nome |
| Histórico de anotações do cliente com filtros (`212:1395`) e "Anotações anteriores" | K02 e KD2 | Não implementado |
| Pedido por link na P10 | P10 | O quadro mostra só o código; o pedido por link está na K02 e na KD2 |
