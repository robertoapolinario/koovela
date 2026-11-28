# TenantSuspendedVersionLag — tenant suspenso por atraso de versão

**Severidade**: crítico · **Fonte**: `infra/observability/alerts/tenancy.yml` · **Spec**: 002 (REQ-TEN-037, REQ-TEN-053)

## O que significa

Ao fim de uma execução concluída, um tenant estava mais de 1 versão atrás do alvo em algum domínio. O código em uso só garante a versão atual e a anterior (REQ-TEN-036). O tenant foi suspenso (`state_reason = version_lag`) e as requisições dele recebem `tenancy.tenant_suspended`. **O cliente está sem serviço.**

## Primeiros 10 minutos

1. Quem e quanto:
   `SELECT HEX(t.tenant_id), v.domain, v.version FROM koovela_platform.tenancy_tenant t JOIN koovela_platform.tenancy_tenant_domain_version v USING (tenant_id) WHERE t.state = 'suspended' AND t.state_reason = 'version_lag';`
2. A causa é a mesma do `migration_pending` que veio antes. Leia o `error_code` da última falha do tenant (`tenant-migration-pending.md`).

## Resolver e registrar

- Corrija a causa e reprocesse a execução: `pnpm koovela migrate --reprocess <run_id>`.
- Com o tenant na versão do alvo, reative: `pnpm koovela tenant transition <tenant_id> --to active --reason "versão em dia"` (US5). Ele só volta a `active` se não restar outro motivo de suspensão aberto.
- Registre o incidente em `docs/ops/`: houve indisponibilidade para um cliente.
