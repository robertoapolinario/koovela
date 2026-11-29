# Tenant em migração pendente

**Spec**: 002 (REQ-TEN-033/037) · **Alertas**: [TenantMigrationPending](alertas/tenant-migration-pending.md), [TenantSuspendedVersionLag](alertas/tenant-suspended-version-lag.md) · **Tela**: G03

O tenant segue atendendo com até 1 versão de atraso (gating, REQ-TEN-045). Com mais de 1, é suspenso. Este procedimento leva o tenant à versão atual.

1. **Ver a falha.** Na G03, o cartão da execução mostra "Falhas da execução": tenant, domínio, versão, `error_code` e posição (`migration=…; errno=…`). Pelo CLI: `pnpm koovela migrate --plan` mostra quantos tenants estão atrás.
2. **Entender o código** (ver o runbook do alerta): `migration_timeout` (tabela grande para a fase), `er_dup_entry` e afins (dado do tenant em conflito), `er_lock_wait_timeout` (contenção).
3. **Corrigir.** Conflito de dado: migração corretiva do domínio dono (nunca edite a migração já aplicada). Contenção: reprocessar fora de pico.
4. **Reprocessar só os pendentes.** Na G03, "Reprocessar falhas" (com justificativa e confirmação), ou `pnpm koovela migrate --reprocess <run_id>`. O tenant volta a `active`.
5. **Se ficou suspenso por atraso**: depois do reprocessamento, reative pela G03 ("Reativar") ou com `pnpm koovela tenant transition <id> --to active --reason "versão em dia" --code version_lag`. O tenant só volta a `active` se não houver outro motivo de suspensão aberto (cobrança, fraude).
