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
| Histórico de anotações do cliente, com filtro por data (app da equipe) | `K02` | `212:1395` | `apps/pro-mobile/app/agenda/care-notes.tsx` |
| Alerta e atalho da ficha na agenda | `P03` | `214:10883` | `apps/tenant-web/app/routes/agenda.tsx` |
| Anotação no atendimento concluído (cliente) | `C03` e `W06` | `209:2338`, `211:2012` | `apps/consumer-mobile/src/care-notes/note-card.tsx` e `apps/consumer-web/app/components/AppointmentCareNotes.tsx` |
| Anotações sobre mim (cliente) | `C33` e `W32` | `209:2421`, `211:2141` | `perfil/anotacoes` nos dois aplicativos do cliente |
| Anotações nas configurações | `P26` | `214:11453` | `apps/tenant-web/app/routes/settings-care-notes.tsx` |

## Ainda sem quadro

| Parte | Base no protótipo | Situação no código |
|---|---|---|
| Confirmação de identidade antes de exportar ou de liberar a leitura ao Gerente | P11 e P26 | Usa os componentes de formulário que o painel já tem (`apps/tenant-web/app/components/StepUp.tsx`), dentro da própria tela |
| Colunas Nível, Origem e Recorrentes da P11 | P11 | Não implementadas: dependem de dados de outras specs |
| Pedido por link na P10 | P10 | O quadro mostra só o código; o pedido por link está na K02 e na KD2 |
| Foto já salva (ver ou ampliar) | nenhum | As telas mostram só a quantidade; falta o desenho e a rota que entrega a foto |
| Filtro por data no computador | KD2 | "Ver todas" abre a lista completa; o filtro existe só no quadro do app |
| "Nova anotação" na P09 | P09 | A anotação nasce de um atendimento; falta definir de qual, a partir da ficha |

## Com quadro, ainda diferente no código

| Parte | Nó no Figma | Motivo |
|---|---|---|
| Confirmação antes de deixar de permitir (`C33`) | `209:2505` | Exige mudar o teste existente `apps/consumer-mobile/__tests__/care-consent.test.tsx` |
