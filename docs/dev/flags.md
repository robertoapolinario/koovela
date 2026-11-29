# Feature flags na Koovela (spec 004)

Regra para toda spec seguinte (REQ-FLG-012, CONST 9.4): **funcionalidade nova visível ao usuário chega a
produção atrás de uma flag `release`, desligada por padrão.** Exceção só registrada no plano da spec.

## Como criar uma flag

1. Acrescente a chave em `packages/contracts/flags/flags.yaml` (`dominio.nome`), com `description`, `owner`,
   `type: release`, `safe_value: false`, `remove_by` (obrigatória em `release`) e `spec`. `client: true` se web
   ou app precisam ler.
2. `pnpm flags:generate`: a chave vira tipo (`useFlag('…')` e `isEnabled('…')` só aceitam chaves do cadastro).
3. No servidor: `ServerFlags#isEnabled(chave, { tenantId })` (`@koovela/platform-flags`), com o tenant do
   contexto, nunca do cliente. Nos apps: `useFlag(chave)` (`@koovela/platform-flags/react`).
4. Teste ligada e desligada: `withFlag(chave, [true, false], (on) => { … })` (`@koovela/testing/with-flag`).
5. No deploy, o `core` cadastra a flag desligada; a liberação por tenant, vertical ou porcentagem é na G09.

## O que o CI confere (`pnpm flags:check`)

- chave no código e fora do cadastro → falha; no cadastro e sem uso → aviso;
- `release` sem `withFlag(…, [true, false])` → falha;
- `release` vencida há mais de 30 dias: PR que toca o código dela falha até remover ou renovar a data.

## O que flags não fazem (REQ-FLG-015)

Flags são operacionais. Liberar função por **plano de assinatura** é da spec 019 e **concessões e degustação**
são da spec 021: nenhuma das duas usa este cadastro para decidir cobrança.
