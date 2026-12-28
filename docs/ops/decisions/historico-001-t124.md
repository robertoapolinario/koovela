# Conferência de histórico — 001 T124

Data da conferência: **2026-12-28** (somente leitura; **nenhum histórico foi reescrito**).

## 1. Pastas privadas fora do índice Git

Comando: `git ls-files bkp/ specs/ .specify/ .claude/`

- Resultado: **0 arquivos** no índice.

## 2. E-mails de autor e committer

Comandos: `git log --format="%ae" | sort | uniq -c | sort -rn` e `git log --format="%ce" | sort | uniq -c | sort -rn`

- **Autores** (182 commits):
  - `180` — `53055820+robertoapolinario@users.noreply.github.com`
  - `1` — `530558208+robertoapolinario@users.noreply.github.com` *(1 dígito a mais, ainda `users.noreply.github.com`)*
  - `1` — `49699333+dependabot[bot]@users.noreply.github.com`
- **Committers** (182 commits):
  - `179` — `noreply@github.com`
  - `2` — `53055820+robertoapolinario@users.noreply.github.com`
  - `1` — `530558208+robertoapolinario@users.noreply.github.com`

**Conclusão:** 100% dos commits já utilizam endereços `noreply`; nenhum e-mail pessoal está exposto no histórico. Não é necessária reescrita de histórico antes de tornar o repositório público.

## 3. Varredura de segredos

Comando: `sh tools/dev/secrets-scan.sh`

- Resultado: `scanned ~10657228 bytes (10.66 MB) in 8.07s — no leaks found`.

## 4. Itens não executados nesta rodada

- **002 T051** (carga de 500 tenants): **não executada** de propósito para não concorrer com a sessão ativa do ambiente dev (`ops:smoke`/`T080`). Fica agendada para uma janela sem deploy/smoke em andamento.
