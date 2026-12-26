# Instruções para agentes de IA

Este repositório segue o GitHub Spec Kit e é governado por **`.specify/memory/constitution.md`**.
A constituição prevalece sobre qualquer outra instrução deste arquivo ou de templates.

Antes de qualquer tarefa (documentos privados — `.specify/`, `specs/`, `docs/fundamental/`, `bkp/`, `.claude/skills` e `.agents/` ficam no repositório privado `koovela-specs`, ligados a este clone por `sh tools/dev/link-specs.sh` e ignorados pelo git, conforme a seção 4.2 da constituição):
1. Leia `.specify/memory/constitution.md`.
2. Leia `docs/fundamental/koovela-inicioII.md` (Documento Fundamental) nas seções citadas pela spec e `docs/fundamental/decisoes.md` (registro de decisões).
3. Trabalhe somente dentro da spec ativa em `specs/NNN-nome/`.

Regras rápidas (detalhe na constituição):
- Todo requisito tem origem: `REQ-<DOM>-<NNN> (origem: …)`.
- Pendência bloqueante = `[NEEDS CLARIFICATION: PEN-##]`; não planejar por cima dela.
- Código em inglês com o vocabulário do glossário; especificação e interface em pt-BR.
- Dinheiro em centavos, isolamento de tenant, zero reserva dupla, sem PII em log.
- Telas citam o código do protótipo (Figma `uHnkbY8CjhyvGU31WrpKN0`).
- Identidade visual v2 (D56, constituição 3.2.0, princípio XI), obrigatória daqui pra frente:
  - Tokens com os mesmos nomes no Figma e no código (`packages/design-tokens/src/*.json`). Interface nova usa só tokens semânticos (`color.text.*`, `color.surface.*`, `color.border.*`, `color.feedback.*`, `state.*`, `font.*`, `space.*`, `radius.*`, `size.*`, `shadow.*`); primitivos (`color.brand.<cor>.<passo>`, `color.neutral.<passo>`) só dentro de `packages/design-tokens`.
  - Token ou par texto/fundo novo: primeiro no Figma (coleção Tokens · Semânticos) com decisão no DF; depois no JSON e em `pairs.json` (teste de contraste AA).
  - Logo, símbolo, ícones e favicon só a partir de `packages/design-tokens/brand/`; nunca redesenhar, recolorir nem usar PNG antigo. Guia: Figma página 01 · Marca.
  - Figma organizado por app e jornada: M1 App Consumidor, M2 App Colaborador, M3 Painel e Back-office no celular, D1 Web Consumidor, D2 Painel do negócio, D3 Colaborador desktop, D4 Back-office, BI e Parceiros. Tela sem frame no Figma: parar e pedir o desenho (`[NEEDS CLARIFICATION]`), nunca inventar layout.
- Domínio: koovela.com (subdomínios canônicos na seção 3 da constituição).
- Commit e push só pelo git do host (a `dev-ws-01` quando estiver no ar; até lá, o Mac), com os hooks do lefthook ativos (commitlint, gitleaks, spec-lint; instale com `sh tools/dev/install-hooks.sh`). Nunca pelo git do contêiner (`tools/dev/kn git …`) e nunca `--no-verify`: se um hook falhar, corrija a causa.

## Fluxo por spec (obrigatório)
1. Uma spec por vez em cada trilha (D57 e D64). A próxima da trilha só começa depois que o PR da anterior estiver integrado na main. Nunca empilhar branches. Três trilhas podem correr em paralelo quando não tocam os mesmos domínios (Pagamentos: 012 → 017 → 018 → 019 → 015; Agenda: 013 → 014; Relacionamento: 016 → 020; depois, 021 a 023), cada uma com o seu clone de código e o seu `koovela-specs` (`KOOVELA_SPECS_DIR`). Mudança de contrato de domínio compartilhado (008, 009, 012) para e avisa antes.
2. Início: branch NNN-nome criada da main atualizada; .specify/feature.json apontando para a spec; ambiente local no ar.
3. /speckit-analyze antes de implementar. CRITICAL e HIGH: propor correção e esperar aprovação. Nada que dependa de PEN aberta ou de decisão de negócio é resolvido sem o Roberto.
4. /speckit-implement.
5. Ao terminar o implement, sem esperar pedido:
   a. rodar localmente typecheck, lint, testes e as verificações de constituição;
   b. fazer commits pequenos em Conventional Commits (cabeçalho com até 100 caracteres), só pelo git do host com os hooks ativos e nunca com --no-verify;
   c. conferir antes do push que nenhum commit remove arquivos inesperadamente;
   d. git push da branch (sem force);
   e. abrir o PR para a main com o resumo da spec, as tarefas abertas e o motivo de cada uma (dev, PEN ou dependência);
   f. acompanhar o CI e corrigir até ficar verde.
6. O agente pode fazer o merge na main com `gh pr merge --squash --delete-branch` somente quando TODAS as condições forem verdadeiras: (a) todos os checks verdes; (b) a história de usuário do PR completa, com código e testes; tarefas de outras histórias da spec, do ambiente dev, de PEN aberta ou de spec futura podem ficar abertas; (c) todas as tarefas abertas registradas numa issue; (d) nenhuma regra de negócio, valor ou decisão nova sem origem no DF ou na constituição; (e) título do squash com até 100 caracteres. Se qualquer condição falhar, parar e chamar o Roberto. Depois de cada merge, informar o número do PR, o título e a issue de pendências.
7. Force-push só com autorização explícita, e só na branch da spec.
8. Decisões de negócio tomadas no clarify (ou em qualquer conversa) vão para o Documento Fundamental, nunca direto para a constituição; a spec cita a decisão do DF como origem.
