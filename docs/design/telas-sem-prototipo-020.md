# Telas da spec 020 sem quadro no protótipo

Protótipo: Figma `uHnkbY8CjhyvGU31WrpKN0`.

## Com quadro

| Tela | Código | Nó no Figma | Onde está no código |
|---|---|---|---|
| Clientes (painel) | `P11` | `12:1535` | `apps/tenant-web/app/routes/clients.tsx` |
| Ficha do cliente (painel) | `P09` | `214:11063` | `apps/tenant-web/app/routes/clients-detail.tsx` |
| Autorização no balcão | `P10` | `214:11351` | `apps/tenant-web/app/routes/clients-consent.tsx` |
| Anotações nas configurações | `P26` | `214:11453` | `apps/tenant-web/app/routes/settings-care-notes.tsx` |

## Ainda sem quadro

| Parte | Base no protótipo | Situação no código |
|---|---|---|
| Confirmação de identidade antes de exportar ou de liberar a leitura ao Gerente | P11 e P26 | Usa os componentes de formulário que o painel já tem (`apps/tenant-web/app/components/StepUp.tsx`), dentro da própria tela |
| Caminho da agenda até a anotação no painel do Colaborador (KD2) | KD2 | A tela existe e abre pelo endereço; falta desenhar o botão que leva a ela |
| Colunas Nível, Origem e Recorrentes da P11 | P11 | Não implementadas: dependem de dados de outras specs |
