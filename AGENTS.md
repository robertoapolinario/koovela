# Instruções para agentes de IA

Este repositório segue o GitHub Spec Kit e é governado por **`.specify/memory/constitution.md`**.
A constituição prevalece sobre qualquer outra instrução deste arquivo ou de templates.

Antes de qualquer tarefa:
1. Leia `.specify/memory/constitution.md`.
2. Leia `docs/fundamental/koovela-inicioII.md` (Documento Fundamental) nas seções citadas pela spec.
3. Trabalhe somente dentro da spec ativa em `specs/NNN-nome/`.

Regras rápidas (detalhe na constituição):
- Todo requisito tem origem: `REQ-<DOM>-<NNN> (origem: …)`.
- Pendência bloqueante = `[NEEDS CLARIFICATION: PEN-##]`; não planejar por cima dela.
- Código em inglês com o vocabulário do glossário; especificação e interface em pt-BR.
- Dinheiro em centavos, isolamento de tenant, zero reserva dupla, sem PII em log.
- Telas citam o código do protótipo (Figma `uHnkbY8CjhyvGU31WrpKN0`).
- Domínio: koovela.com (subdomínios canônicos na seção 3 da constituição).
- Commit e push só pelo git do host, com os hooks do lefthook ativos (commitlint, gitleaks, spec-lint; instale com `sh tools/dev/install-hooks.sh`). Nunca pelo git do contêiner (`tools/dev/kn git …`) e nunca `--no-verify`: se um hook falhar, corrija a causa.
