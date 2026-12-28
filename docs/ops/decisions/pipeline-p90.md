# Tempo do pipeline (p90)

Metas: PR ≤ 15 min (p90, US2); merge → staging/dev saudável ≤ 20 min (SC-005, US3).

Como medir: `gh run list --workflow pr.yml --status success --limit 25 --json databaseId,headBranch,createdAt,updatedAt,conclusion`
e `gh run list --workflow deliver.yml --status success --limit 25 --json databaseId,headBranch,createdAt,updatedAt,conclusion`.

Medição realizada em **2026-12-28** (25 execuções recentes com sucesso de cada workflow, sem reescrever histórico).

## Resumo

| Workflow | Amostra | Mín | p50 | p90 | Máx (regime normal) | Meta | Situação |
|---|---:|---:|---:|---:|---:|---:|---|
| `pr.yml` | 25 | 11m18s | 12m39s | **13m44s** | 27m19s | ≤ 15 min | **Atingida** |
| `deliver.yml` | 23 em regime normal (25 total*) | 6m25s | 7m39s | **8m35s** | 10m11s | ≤ 20 min | **Atingida** |

\*Duas execuções antigas de `deliver.yml` tiveram rerun manual tardio (> 1 h, máx `281m36s`), excluídas apenas do regime normal para não distorcer a latência real do pipeline.

## PR (10 execuções mais recentes)

| Data (UTC) | Run | Branch | Duração |
|---|---:|---|---:|
| 2026-12-28 | `52302898112` | `010-residuos-acabamento` | 11m18s |
| 2026-12-28 | `52302490299` | `011-residuos-chargeback-e-pacotes` | 13m28s |
| 2026-12-28 | `52302409532` | `010-residuos-formas-multa-gateway` | 11m53s |
| 2026-12-28 | `52301602325` | `011-residuos-limites-uso-entrega` | 13m22s |
| 2026-12-28 | `52300914029` | `011-residuos-modelos-politica` | 12m27s |
| 2026-12-28 | `52299957579` | `010-residuos-policy-evaluate` | 12m39s |
| 2026-12-28 | `52299459504` | `011-residuos-avisos-equipe` | 13m27s |
| 2026-12-28 | `52298656142` | `010-residuos-sinal-cancelamento` | 12m49s |
| 2026-12-28 | `52298180530` | `000-dev-backup-mysql-host` | 13m44s |
| 2026-12-28 | `52298123029` | `000-teste-espera-serie` | 12m51s |

p90 (25 execuções): **13m44s** (dentro da meta de ≤ 15 min).

## Merge → dev (`deliver.yml`, 10 execuções mais recentes)

| Data (UTC) | Run | Branch | Duração |
|---|---:|---|---:|
| 2026-12-28 | `52300527776` | `main` | 7m55s |
| 2026-12-28 | `52298160140` | `main` | 8m35s |
| 2026-12-28 | `52284142141` | `main` | 7m49s |
| 2026-12-28 | `52280187865` | `main` | 7m00s |
| 2026-12-28 | `52221925964` | `main` | 7m20s |
| 2026-12-28 | `52220183131` | `main` | 7m40s |
| 2026-12-28 | `52218104048` | `main` | 6m57s |
| 2026-12-28 | `52216298067` | `main` | 6m25s |
| 2026-12-27 | `52168274476` | `main` | 7m56s |
| 2026-12-27 | `52166754289` | `main` | 10m11s |

p90 (regime normal, 23 execuções): **8m35s** (dentro da meta de ≤ 20 min, SC-005).
