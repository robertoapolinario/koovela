# Canário da migração falhou

**Spec**: 002 (REQ-TEN-034) · **Alerta**: [MigrationCanaryFailed](alertas/migration-canary-failed.md) · **Deploy**: `koovela-deploy` (passo de migração)

O release parou antes da troca de versão: os processos seguem na versão anterior, que funciona com o schema de todos os tenants. Nada rodou fora do canário.

1. **Confirmar o estado.** `pnpm koovela migrate --plan` (no host de aplicação, imagem `migrate`) e a G03: a última execução está `canary_failed`, com 1 a 5% dos ativos tentados.
2. **Ler a falha do canário** em "Falhas da execução" (G03). Uma falha no canário quase sempre é da migração, não do tenant.
3. **Reproduzir no local**: `pnpm koovela up`, `pnpm koovela tenant seed --count 3`, `pnpm koovela migrate`.
4. **Desfazer o que o canário aplicou**, se for o caso: `pnpm koovela migrate --rollback <run_id>` (recusado se houver `contract`; nesse caso, migração corretiva).
5. **Corrigir num PR novo.** Uma migração aplicada nunca muda: crie outra. O portão "migrações novas × 3 tenants sintéticos" tem que passar. O próximo release roda o canário de novo.
