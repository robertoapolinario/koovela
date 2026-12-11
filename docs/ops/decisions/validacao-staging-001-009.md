# Validação operacional e funcional em staging — Specs 001 a 009

**Data**: 2026-12-09 a 2026-12-11 · **Ambiente**: staging (`*.koovela.com` / `*-stg.koovela.com`, OCI ARM64) · **Operador**: `sre-roberto`

## Resumo por bloco

| Bloco / Spec | Escopo validado | Evidência principal | Resultado |
| --- | --- | --- | --- |
| **001 · Fundação & Backups** | Backups OCI + R2 (`restic`), `binlog-ship.sh`, `metrics.sh`, timers systemd, `ops:restore-test`, Grafana/Prometheus, `/v1/health` | `docs/ops/restore-tests/2026-12.md` (`result: success`, `2 min`, `7 schemas`, `127 tabelas`, replay de binlog); `koovela_backup_last_status=1` no Grafana; `/v1/health?ping=1` `ok` (`mysql` 17ms, `redis` 2ms, `rabbitmq` 50ms, `core` 6ms) | **Aprovado** |
| **002 · Tenancy & Restore** | Provisionamento + idempotência, `T080` restore por tenant, `T051` migração em massa, `T086` limite de 1.000 schemas, `G05` | Provisionamento `5,5 s`; `T080` (`docs/ops/runbooks/restaurar-tenant.md`): `57 s` restore + `19 s` swap; `T051` (`docs/ops/decisions/carga-migracao-002.md`): `1.002` tenants em `27,3 s`; `T086` (`docs/ops/decisions/limite-schemas-002.md`): OOM mapeado em `6g` sob `verify` completo | **Aprovado** |
| **003 · Identidade & Acesso** | Login SRE + 2FA em `admin-stg.koovela.com`, Cloudflare Access, step-up 5 min em ações sensíveis, OTP consumidor via Redis fake em staging | Acesso completo ao Admin com TOTP; step-up exigido após 5 min em `G09` | **Aprovado** |
| **004 · Auditoria & Flags** | Selos diários no R2 + Bucket Lock 5 anos no plano gratuito, trilha central `G10`, exportação CSV + prova SHA-256/RFC 8785, feature flags `G09` + rollback em 1 clique | `docs/ops/decisions/r2-bucket-lock.md`; `audit verify` gravando `2026-12-10` e `2026-12-11`; exportação CSV (46 registros) + `-prova.json`; toggle + rollback `v1` de `platform.example_banner` em `Staging` | **Aprovado** |
| **005–009 · Negócio, Catálogo, Equipe, Agenda & Agendamento** | Fluxo completo fim a fim (negócio, filial, catálogo, equipe/escalas/comissão, motor de agenda, vitrine `W07`→`W10`→agendamento) | Smoke automatizado `ops:smoke` + validação manual em staging + correções integradas nos PRs #50, #52, #54, #56, #58, #61, #63, #64 e #65 | **Aprovado** |

## Observações registradas para acompanhamento (não bloqueantes para Spec 010)

- **Observabilidade (Loki)**: `packages/platform/otel` envia métricas e traces por OTLP; logs de stdout dos contêineres ainda ficam no `docker logs` / `journald` (sem coletor enviando para o Loki).
- **MySQL em 1.000+ tenants**: ver recomendações de tuning de `table_definition_cache` / limite de RAM em `docs/ops/decisions/limite-schemas-002.md`.
- **Itens de specs futuras / PENs abertas**: permanecem nas respectivas issues (`PEN-08`, `PEN-35`, fluxo self-service "Esqueci minha senha" `#39`, specs `021`/`022`, Android).
