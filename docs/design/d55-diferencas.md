# D55/D56 · Shells × Figma reorganizado

**Protótipo**: Figma `uHnkbY8CjhyvGU31WrpKN0`, página "02 · Fundamentos e componentes" (componentes de shell) e páginas D1–D4.
**Implementação**: `packages/ui-web` (`Shell.tsx`, `StaffAuth.tsx`, `styles.css`) e os layouts dos apps web; `packages/ui-native` e as telas de autenticação dos apps mobile.
**Conferido em** 2026-12-16 (spec 001, T150), depois dos tokens v2 da D56 (T148, T149).

Componentes do Figma usados na conferência:

| Nó | Componente | Shell no código |
|---|---|---|
| 4:217 | Barra lateral · Painel do Cliente | `SidebarLayout` tema claro (`tenant-web`: tenant e pro) |
| 4:312 | Barra lateral · Back-office | `SidebarLayout` tema escuro (`admin-web`) |
| 4:200–4:215 | Item de navegação (Claro/Escuro, ativo/inativo) | `.kv-nav a` |
| 4:408 | Barra superior · Web | `TopBarLayout` (`consumer-web`) |
| 3:19 | Botão (Primário, Secundário, Fantasma, Escuro × Médio, Grande) | `Button` |
| 3:33 | Campo (Padrão, Foco, Erro) | `Field` |
| 119:21 | Logo (Elo) | `Logo` / `LogoSymbol` (T148) |

## Igual ao protótipo

- Fundo das páginas em creme (`color.surface.page` = creme 50) em todos os apps web e nas telas mobile migradas.
- Raios 8/14/20 e pílula vindos dos tokens (`radius.sm|md|lg|pill`).
- Tipografia DM Sans pelos tokens `font.*` (corpo 15/1,5, pequeno 13/1,45, legenda 12/1,4).
- Anel de foco em oliveira (`state.focus-ring`), 2 px com afastamento de 2 px, em todos os controles.
- Logo vetorial nas telas de autenticação (web e mobile), nas variantes positiva e negativa.
- Botão primário terracota com texto `text.on-brand`; campo com borda `border.input`, raio e erro em `feedback.error`.

## Corrigido nesta conferência

| # | Protótipo | Antes | Agora |
|---|---|---|---|
| 1 | Barra lateral do Painel do Cliente branca (`surface.card`) com borda à direita | Oliveira, igual ao back-office | `surface.card`, borda `border.default`, texto `text.secondary` |
| 2 | Item ativo (claro): fundo `surface.brand-subtle`, texto `text.brand` em corpo forte | Fundo oliveira 700 com filete creme | Como no protótipo |
| 3 | Item inativo em corpo regular (15/400) | Corpo forte (15/600) | Corpo regular; só o ativo em corpo forte |
| 4 | Barra lateral do back-office em oliveira (`surface.nav`) | Neutro 900 (`surface.nav-dark`) | `surface.nav`; passar o mouse em `state.hover-nav` |
| 5 | Item ativo (escuro): fundo `surface.warm`, texto `text.heading` | Neutro 700 com filete creme | Como no protótipo |
| 6 | Espaçamento interno da barra lateral 24/16 | 16/12 | `space.5` / `space.4` |

Os pares de contraste usados (texto da marca sobre brand-subtle, heading sobre warm, on-brand sobre nav e hover-nav) já estão em `pairs.json` e passam AA.

## Diferenças registradas em T148–T149 (troca de primitivo por semântico)

| # | Onde | Antes | Agora | Motivo |
|---|---|---|---|---|
| 7 | Avatar (`.kv-avatar`, telas mobile) | `brand.terracota.100` | `surface.brand-subtle` | Regra D56: só tokens semânticos. O Figma ainda usa o primitivo no componente Avatar (3:60); a cor visível muda pouco. |
| 8 | Boas-vindas do app do consumidor | Texto creme e oliveira 100 por primitivo | `text.on-brand` e `text.on-dark-muted` | Mesma regra; contraste conferido em `pairs.json`. |
| 9 | Cartão de execução (`schemas.css`, G03) | Texto creme 100 | `text.on-brand` (branco) | Não há semântico creme para texto; branco sobre oliveira passa AA. |
| 10 | Cartão de autenticação | Sombra própria | `shadow.floating` | Sombra do token, igual ao cartão do Figma. |
| 11 | Etapa do cartão de autenticação | Terracota primitivo | `text.brand` | Terracota 600 como texto fica abaixo de AA em fundo branco; `text.brand` é o tom AA. |

## Diferenças que ficam (e por quê)

| # | Protótipo | Implementação | Motivo / destino |
|---|---|---|---|
| 12 | Largura da barra lateral 248 px | 248 px (`size.sidebar`) | Resolvido em 2026-12-17 (estrutura nova dos shells). |
| 13 | Altura do item de navegação 40 px, raio 12 | 44 px (`size.touch-target`), raio 8 (`radius.sm`) | 44 px é o alvo de toque mínimo da constituição; raio 12 não existe na escala 8/14/20. |
| 14 | Logo, seletor (tenant/filial ou ambiente), seções em caixa alta, ícones por item, bloco do usuário com avatar | Igual ao protótipo desde 2026-12-17: seções e ícones vêm do contrato `shell-navigation.json`; seletor de filial e de ambiente na barra lateral; conta em uso no back-office (`/v1/admin/me`) | O painel e o modo /pro ainda não têm o bloco da conta: falta uma operação que devolva o nome e o papel do colaborador. |
| 15 | Barra superior do painel e do back-office (4:408): trilha, busca em pílula e sino, altura 72 px, sem borda | Trilha com a seção da página desde 2026-12-17; altura 64 px (`size.topbar`) e borda inferior | Busca e central de avisos do painel (P28) não têm requisito nas specs entregues: entram com a spec que as trouxer. |
| 16 | Botão Médio 40 px e Grande 52 px, sempre em pílula; tipos Fantasma e Escuro | Altura 44 px, raio `md` (pílula só no cartão de autenticação); tipos primário e secundário | Tokens `size.control.md|lg` já existem (D56). Variantes e tamanhos entram no prompt A. |
| 17 | Campo: altura 48, raio 14, rótulo em legenda, foco com borda de 2 px | Altura 44, raio 8, rótulo em corpo forte, foco pelo anel global | Prompt A (Campo). |
| 18 | Shells mobile (M1–M3): barra de abas com ícone e rótulo em legenda | Igual desde 2026-12-17: ícones do contrato desenhados por `@koovela/ui-native/icon`, ativo em `text.brand`, rótulo em `font.caption` | — |

## Pendências para o design

- Avatar (3:60) e seletores das barras laterais (4:221, 4:316) ainda usam primitivos (`brand.terracota.100`, `brand.oliveira.600`, `brand.oliveira.100`). Trocar pelos semânticos equivalentes no Figma.
- Raio 12 do item de navegação fora da escala 8/14/20.
