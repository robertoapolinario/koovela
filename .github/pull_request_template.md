## Resumo

<!-- Spec e etapa (ex.: 012, Phase 3 / US1). Uma história por PR. -->

## Tarefas × evidência

| Tarefa | Arquivo(s) | Teste que comprova |
| --- | --- | --- |
| T0xx | | |

## Definição de pronto (história de spec)

- [ ] Rotas registradas no plugin do serviço, domínio no registry do runtime, expostas no gateway, ações no `permissions.yaml`
- [ ] Telas no `routes.ts`, atrás da flag, só com componentes exportados por `@koovela/ui-web`, citando o código do Figma
- [ ] Migração própria para dado novo, acrescentada às listas de catálogo dos testes
- [ ] Um teste de integração (Testcontainers) por cenário de aceitação, mais isolamento A → B = 404
- [ ] Teste de contrato por operação: sucesso, 401, 403 e 422
- [ ] Flag nova com `withFlag(..., [true, false])`
- [ ] Portão local verde antes do push: `turbo lint typecheck test`, `arch:check`, `flags:check`, `wiring:check`, `env:check`, `contracts:check`, `pin:check`

## Tarefas abertas e motivo

<!-- Cada uma com o motivo: dev, PEN-xx ou spec futura. Registradas na issue de pendências da spec. -->
