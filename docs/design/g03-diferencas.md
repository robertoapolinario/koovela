# G03 · Provisionamento e migração de schema — implementação × protótipo

**Protótipo**: Figma `uHnkbY8CjhyvGU31WrpKN0`, página "05 · Back-office Gestão + BI", frame `17:686`.
**Implementação**: `apps/admin-web/app/routes/schemas/` (spec 002, T073). Conferida em 2026-11-28 (T074), a 1440 × 1024, com dados simulados.

## Igual ao protótipo

- Título "Schemas por tenant" com subtítulo e botão secundário "Provisionar tenant".
- Cartão oliveira da execução: ícone de camadas, título, barra de progresso terracota sobre oliveira-700, e indicadores "Aplicada X de Y", "Falhas" e "Reversível".
- Tabela em cartão branco: cabeçalho em neutro-50, linhas com borda neutro-100, nome do schema em corpo forte e selo de status com ponto.
- Cartão lateral "Provisionar novo tenant" (340 px), com passos marcados por ícones de check e relógio e a nota do alvo de 2 minutos.
- Cores, tipografia e raios vêm dos tokens (`@koovela/design-tokens`), que espelham as variáveis do Figma.

## Diferenças e por quê

| # | Protótipo | Implementação | Motivo |
|---|---|---|---|
| 1 | Botão "Nova migração" | Ausente | Migração nova só sai do release (`koovela-deploy` → `pnpm koovela migrate`), com o portão do PR. REQ-TEN-050 não lista essa ação na tela. |
| 2 | Botão "Pausar" na execução | "Reprocessar falhas" e "Reverter execução", com a última execução terminada | As ações da REQ-TEN-050 são provisionar, reprocessar, reverter, suspender, reativar e arquivar. O executor não pausa: cada tenant tem tempo limite e a execução termina sozinha. |
| 3 | Indicadores "Tempo médio por schema" e "Indisponibilidade" | "Canário" e "Tempo restante" (`eta_seconds`) | O contrato `MigrationRun` traz canário e ETA, não a média nem a indisponibilidade. A indisponibilidade é medida pelo teste de carga (T040/T051), não pela execução. |
| 4 | Colunas "Versão" (release, ex. v2026.11.20), "Tamanho" e "Status" | "Versão por domínio" (ex. `catalog@2`), "Última migração", "Falhas" e "Estado" (+ "Ações") | O registro guarda a versão por domínio (data-model.md `tenant_domain_version`), não por release. O tamanho do schema não está no contrato. As ações por linha atendem REQ-TEN-050. |
| 5 | Nome do schema pelo slug (`tenant_studio_bela`) | Nome físico `t_<hex32>` | O schema não leva dado do negócio (research R1). Nome comercial é da spec 005. |
| 6 | Selos "Confirmado / Pendente / No-show" (componente de agendamento) | Selo por estado do tenant (Ativo, Migração pendente, Suspenso…) | Mesmo componente visual com os estados do data-model §3. |
| 7 | Texto verde sobre fundo verde no selo e na nota do alvo | Texto `text.primary` sobre o fundo do tom, com o tom no ponto e na borda | Contraste AA (axe, `pairs.json`): o tom de sucesso e o de alerta como texto sobre o próprio fundo ficam abaixo de 4,5:1. |
| 8 | Sem filtros visíveis | Chips de estado e campos "Domínio" e "Versão abaixo de" | Filtros por estado e versão exigidos pela REQ-TEN-050 e pelo contrato `listTenantsForOps`. |
| 9 | Sem detalhe de falha | "Falhas da execução" expansível no cartão (tenant, domínio, versão, código e posição) | REQ-TEN-050: detalhe de falha sem dado de negócio. |
| 10 | Barra lateral com logo, seletor de ambiente, seções e usuário; barra superior com busca | Shell atual do `admin-web` (`SidebarLayout` da 001) | Fora do escopo da G03: o shell é da spec 001 e vale para todas as telas. |
| 11 | Passos do cartão lateral: "usuário de menor privilégio", "índice global de identidade", "semear vertical" | Schema, baseline por domínio, permissões por domínio e verificação | Passos reais do provisionamento (T031). Identidade e vertical chegam nas specs 003 e 005. |

## Pendências para o design

- Incluir no protótipo os filtros, o detalhe de falha e o diálogo de ação com justificativa e confirmação (REQ-TEN-051).
- Ajustar os pares de cor dos selos de sucesso e alerta para AA (diferença 7).
