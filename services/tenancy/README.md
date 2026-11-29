# services/tenancy

Domínio `tenancy` (spec 002): registro de tenants, máquina de estados, provisionamento de schema,
execuções de migração, restauração de um tenant e verificação diária. Carregado pelo processo
`core`; as tarefas longas rodam no `workers`.

| Pasta | Conteúdo |
|---|---|
| `src/provisioning` | Pedido, passos idempotentes, retentativa, baseline |
| `src/lifecycle` | Máquina de estados, transições, gating |
| `src/migration-runs` | Orquestração do executor: canário, reprocessamento, rollback |
| `src/restore` | Restauração de um tenant |
| `src/verify` | Verificação diária de estrutura e grants |
| `src/http` | `/v1/internal/tenancy` e `/v1/admin/tenancy` |
| `migrations` | Tabelas de `koovela_platform` do `tenancy` |
