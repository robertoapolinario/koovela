# Carga de migração em massa — Spec 002 (T051 / SC-003)

**Data**: 2026-12-11 · **Ambiente**: staging (`app-stg-01` → `db-stg-01`) · **Operador**: `sre-roberto` · **Release**: `2026.12.11-57001e0`

## Meta

Migrar uma frota de 500+ tenants sintéticos sem falha e dentro do teto de **30 minutos** (SC-003 / REQ-TEN-030..034).

## Medição real

| Etapa | Comando | Resultado | Duração |
| --- | --- | --- | --- |
| Seed 500 tenants | `tenant seed --count 500` | `500/500 ok` (`0` falhas) | `4,2 s` |
| Migração `scheduling` | `migrate --domain scheduling` | `apply 01a26703-dd82-773e-bac1-fbd505cd744b: completed` (`alvo scheduling@5; canário 51; 1002 ok, 0 com falha, 0 sem tentar`) | **`27,3 s`** |
| Seed 1.000 tenants | `tenant seed --count 1000` | `1000/1000 ok` (`0` falhas) | `4,4 s` |
| Provisionamento unitário | `tenant provision --synthetic --time` | `active` (`catalog@1, scheduling@5, tenancy@6, workforce@1`) + idempotência confirmada | `5,5 s` (meta `< 2 min`) |

## Conclusão

A migração orquestrada (globais → canário de 51 tenants → demais 951 tenants) concluiu em **27,3 s** para **1.002 tenants** com zero falhas, muito abaixo do teto de 30 minutos (SC-003).
