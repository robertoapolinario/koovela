# TenantProvisioningFailed — provisionamento terminou em `provisioning_failed`

**Severidade**: crítico · **Fonte**: `infra/observability/alerts/tenancy.yml` · **Spec**: 002 (REQ-TEN-024, REQ-TEN-053)

## O que significa

Um pedido de provisionamento falhou 3 vezes seguidas (`tenancy_provisioning_request.attempts = 3`). O tenant ficou em `provisioning_failed` e não atende requisições.

## Primeiros 10 minutos

1. Descubra o tenant e o código do erro (sem dado de linha):
   `SELECT HEX(tenant_id), last_error_code, attempts, started_at, finished_at FROM koovela_platform.tenancy_provisioning_request WHERE status = 'failed' ORDER BY finished_at DESC LIMIT 5;`
2. O código diz o passo e a causa (`<passo>:<código>`):
   - `schema:er_dbaccess_denied_error` ou `grants:er_tableaccess_denied_error`: o `koovela_migrator` perdeu permissão; confira `infra/compose/mysql-init/10-koovela-migrator.sh`.
   - `schema:econnrefused` ou `*:econnreset`: MySQL fora ou reiniciando; veja o alerta `HostDown` e o painel do MySQL.
   - `verify:structure_mismatch` ou `verify:version_mismatch`: a baseline da imagem não bate com o schema; confira se o release gerou `infra/migrations/baselines/baselines.json`.
   - `grants:provisioning_injected_failure`: falha injetada em teste (`--inject-failure`), só em local/test.
3. Logs do `workers`: `docker logs koovela-workers-1 --since 30m | grep tenancy.provisioning`.

## Resolver e registrar

- Corrigida a causa, peça de novo com uma chave nova (o mesmo tenant volta de `provisioning_failed` para `provisioning`):
  `pnpm koovela tenant provision --tenant-id <uuid> --key <nova-chave> --time`
- Os passos são idempotentes; nada é apagado e o schema existente é reaproveitado.
- Se houve impacto para um cliente (onboarding parado), registre o incidente em `docs/ops/`.
