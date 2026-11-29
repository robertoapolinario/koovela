# Provisionamento de tenant falhou

**Spec**: 002 (REQ-TEN-020..024) · **Alertas**: [TenantProvisioningFailed](alertas/tenant-provisioning-failed.md), [TenantProvisioningSlow](alertas/tenant-provisioning-slow.md) · **Tela**: G03 (back-office, "Schemas")

Procedimento completo, do diagnóstico ao reprocessamento. O alerta traz o resumo; aqui está o passo a passo.

1. **Achar o tenant e o passo.** Na G03, filtre "Falha no provisionamento". No banco: `SELECT HEX(tenant_id), last_error_code, attempts FROM koovela_platform.tenancy_provisioning_request WHERE status = 'failed' ORDER BY finished_at DESC LIMIT 10;`. O código é `<passo>:<causa>`, sem dado de linha.
2. **Corrigir a causa** pelo passo:
   - `schema` ou `grants` + `er_*access_denied*`: permissões do `koovela_migrator` (infra/compose/mysql-init/10-koovela-migrator.sh).
   - `baselines` ou `verify`: baseline da imagem diferente do esperado. Confira o `baselines.json` do release (`pnpm --filter @koovela/migrations baseline:check`).
   - `*:econnrefused`, `*:econnreset`: banco fora do ar (alerta `HostDown`).
3. **Pedir de novo.** Pela G03, ação "Provisionar" na linha do tenant (com justificativa). Ou pelo CLI, com chave nova: `pnpm koovela tenant provision --tenant-id <uuid> --key <nova-chave> --time`. Os passos são idempotentes e o schema existente é reaproveitado.
4. **Confirmar.** O tenant fica `active` em menos de 2 minutos, e o painel "Tenancy" mostra o p95 do provisionamento de volta abaixo da meta.
5. **Registrar** em `docs/ops/` se um cliente ficou sem onboarding.
