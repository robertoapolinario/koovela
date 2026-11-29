---
description: "Lista de tarefas da spec 003 — Identidade e acesso"
---

# Tasks: Identidade e acesso

**Input**: documentos de `specs/003-identidade-acesso/` (locais, fora do repositório público).

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md); specs 001 e 002 concluídas.

**Tests**: incluídos. O Princípio VIII (portão G-VIII) exige escrever os testes primeiro. Em cada história, as tarefas de teste vêm antes e DEVEM falhar antes do código. Os testes de integração rodam com Testcontainers (MySQL, Redis, RabbitMQ reais).

**Organization**: por história de usuário (US1–US8). A ordem segue a prioridade da spec ajustada pelas dependências: a matriz (US4) vem antes da equipe (US3), e as contas da Gestão (US7) vêm antes da sessão de suporte (US5).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: pode rodar em paralelo (arquivos diferentes, sem dependência de tarefa incompleta).
- **[Story]**: história de usuário (US1…US8).
- Caminhos relativos à raiz do repositório `koovela/`, na estrutura do plan.md.

---

## Phase 1: Setup

**Purpose**: criar o domínio `identity`, os pacotes de plataforma novos e as dependências.

- [X] T001 Criar o domínio `services/identity/`: `package.json`, `tsconfig.json`, plugin Fastify registrado em `KOOVELA_DOMAINS` e as pastas `src/{consumer,otp,staff,team,platform-admins,sessions,support-sessions,http}` e `migrations/`.
- [X] T002 [P] Criar os pacotes `packages/platform/crypto/`, `packages/platform/sms/`, `packages/platform/authz/` e `packages/platform/email/` (`package.json`, `tsconfig.json`, `src/index.ts`).
- [X] T003 [P] Adicionar as dependências fixadas por versão: `@node-rs/argon2`, `jose`, `@simplewebauthn/server`, `@simplewebauthn/browser`, `otplib` e `libphonenumber-js` nos pacotes de serviço; `react-native-passkey` e `expo-secure-store` nos apps.
- [X] T004 [P] Copiar os contratos para `packages/contracts/openapi/identity.openapi.yaml`, `packages/contracts/asyncapi/identity-events.asyncapi.yaml` e `packages/contracts/rbac/permissions.schema.json` (fonte: `specs/003-identidade-acesso/contracts/`) e rodar `pnpm contracts:generate`.
- [X] T005 [P] Adicionar ao esquema de `packages/platform/config/` as chaves abaixo e atualizar `.env.example`:
  - `JWT_SIGNING_KEY_REF`, `JWT_KID`, `CRYPTO_KEK_REF`, `CRYPTO_KEK_LOCAL` (só em dev), `HMAC_KEY_PHONE`, `HMAC_KEY_EMAIL`, `HMAC_KEY_CPF`, `HMAC_KEY_OTP`, `TURNSTILE_SECRET` e `HIBP_ENABLED`, com `secret: true` onde couber;
  - `SMS_PRIMARY` e `SMS_FALLBACK`;
  - `EMAIL_PROVIDER` (`resend`, `mailpit` ou `fake`).
- [X] T006 [P] Adicionar o Mailpit em `infra/compose/dev.yml`, no endereço `mail.koovela.localhost`.

---

> **Nota da implementação (2026-11-28)**: na cópia de `packages/contracts/openapi/identity.openapi.yaml` as operações levam `tags` (`internal` no pré-cadastro, `client` no resto) para o SDK de navegador não levar a API interna; três descrições inline com vírgula foram postas entre aspas (YAML inválido, corrigido também em `contracts/`). O registro do `workers` passou a incluir o `tenancy` (faltava desde a 002).

## Phase 2: Foundational (pré-requisitos bloqueantes)

**Purpose**: cifra por campo, tabelas de `koovela_identity`, sessões e tokens, autenticação básica no gateway, eventos e adaptadores de SMS e e-mail.

**⚠️ CRITICAL**: nenhuma história começa antes desta fase.

### Testes da fundação (escrever primeiro; devem falhar)

- [X] T007 [P] Teste de `packages/platform/crypto` em `packages/platform/crypto/src/envelope.test.ts`:
  - AES-256-GCM envelope `{key_version, nonce, ciphertext}` com ida e volta;
  - nonce único;
  - rotação de DEK lê as versões antigas;
  - HMAC determinístico por tipo de campo normalizado (REQ-IDN-004).
- [X] T008 [P] Teste "campo `@pii` em claro" em `services/identity/src/__tests__/pii-at-rest.int.test.ts`: falha se alguma coluna 🔒 de `data-model.md` for gravada sem cifra (`consumer.name`, `consumer.phone`, `consumer.email`, `consumer.cpf`, `consumer.birth_date`, `person.display_name`, `staff_account.email`, `staff_account.mfa_totp_secret`, `invitation.email`) (CONST IV).
- [X] T009 [P] Teste de tokens em `services/identity/src/sessions/tokens.test.ts`:
  - JWT Ed25519 com `sub`, `sid`, `kind`, `tid` e `auth_time`, sem papéis, validade de 15 min;
  - refresh opaco guardado só como hash;
  - reutilização de refresh já trocado revoga a família (`data-model.md` `refresh_token.family_id`, `refresh_token.rotated_at`; REQ-IDN-030).
- [X] T010 [P] Teste do plugin `authn` do gateway em `services/gateway/src/plugins/authn.test.ts`: JWT inválido → 401; sessão em `sess:revoked:{sid}` → 401 na requisição seguinte; JWKS em cache.
- [X] T011 [P] Teste dos adaptadores em `packages/platform/sms/src/sms.test.ts` e `packages/platform/email/src/email.test.ts`: o `fake` grava a mensagem para leitura; failover do primário para o alternativo; nenhum conteúdo de mensagem nos logs.

### Implementação da fundação

- [X] T012 Implementar `packages/platform/crypto/src/{envelope,hmac,keys}.ts`: DEK por domínio e versão cifrada pela KEK do OCI Vault (KEK local em dev), HMAC por tipo, normalizadores de celular (E.164), e-mail e CPF, e job de reescrita em lote para rotação (research R9).
- [X] T013 Criar a migração `services/identity/migrations/0001_identity_core.ts` no `koovela_identity` com:
  - `consumer`: UNIQUE em `data-model.md` `consumer.phone` (via `phone_hmac`) e `consumer.cpf` (via `cpf_hmac`); CHECK em `consumer.profile_stage` e `consumer.state`;
  - `otp_challenge`: CHECK em `otp_challenge.purpose` e `otp_challenge.state`;
  - `erasure_request`, `person`;
  - `staff_account`: UNIQUE em `staff_account.email` (via HMAC); CHECK em `staff_account.state` e `staff_account.kind`;
  - `webauthn_credential`, `recovery_code`;
  - `tenant_membership`: índice único `(tenant_id, person_id, role)`; CHECK em `tenant_membership.role` e `tenant_membership.state`;
  - `invitation`, `platform_admin_profile`;
  - `session`: CHECK em `session.subject_kind` e `session.surface`;
  - `refresh_token`, `support_session`, `privileged_action_log` (append-only) e `outbox`.
- [X] T014 Implementar a emissão e o refresh em `services/identity/src/sessions/{issue,refresh,revoke}.ts`:
  - JWT Ed25519 com `kid` rotativo e JWKS interno;
  - refresh rotativo com `family_id`, e reutilização → revogação da família e evento `identity.session.revoked.v1` com `reuse_detected`;
  - revogação grava `sess:revoked:{sid}` com TTL de 15 min (research R5).
- [X] T015 Implementar as durações por superfície em `services/identity/src/sessions/policy.ts`, conforme `data-model.md` `session.surface` e `session.idle_expires_at` (REQ-IDN-031).
- [X] T016 Implementar o plugin `services/gateway/src/plugins/authn.ts`: validação do JWT pelo JWKS em cache, checagem de revogação no Redis, extração de `kind`/`sub`/`sid`/`tid`/`ss_id` e injeção do `ActorContext` em `packages/platform/tenancy` (REQ-IDN-041).
- [X] T017 [P] Implementar `packages/platform/sms/` (`SmsProvider` com adaptadores `fake` e `generic-http` configurável, mais failover e webhook de status) e `packages/platform/email/` (`EmailSender` com `resend`, `mailpit` e `fake`, remetente `notificacoes@mail.koovela.com`) (research R3/R4).
- [X] T018 Implementar o outbox e o publicador do `identity` e os eventos do `identity-events.asyncapi.yaml`, sem PII, em `services/identity/src/events.ts` (REQ-IDN-081).
- [X] T019 Implementar os cookies web (`HttpOnly`, `Secure`, `SameSite=Lax`, por subdomínio) e o CSRF *double submit* com `X-Koovela-CSRF` em `services/gateway/src/plugins/cookies-csrf.ts` (REQ-IDN-033).
- [X] T020 [P] Implementar o subcomando `pnpm koovela otp last <celular>` (leitura do adaptador `fake`) em `tools/koovela-cli/src/commands/otp.ts`.

**Checkpoint**: tokens emitidos, validados e revogados; cifra por campo testada.

> **Nota da implementação (2026-11-28)**: o T008 virou guarda na escrita: o plugin `piiGuardPlugin` (`@koovela/platform-crypto`) recusa `INSERT`/`UPDATE` com valor em claro nas colunas 🔒, e o teste prova isso no banco real (a conexão do domínio leva o plugin por `DomainModule.dbPlugins`). A verificação do JWT fica em `@koovela/platform-authz` (o gateway não pode importar `services/identity`); o `identity` só assina. A reutilização de refresh (T009) é testada em `sessions/sessions.int.test.ts`. O `koovela_identity` passou a receber grant por tabela, para a `identity_privileged_action_log` ficar append-only. Tabelas novas além do data-model: `identity_crypto_key` (DEKs cifradas pela KEK) e `otp_challenge.delivery_failures`.

---

## Phase 3: User Story 1 - Consumidor entra com celular e OTP (Priority: P1) 🎯 MVP

**Goal**: etapa 1 com nome e celular, verificada por OTP no app e na web, sem permitir descobrir quais celulares estão cadastrados e com limites anti-abuso.

**Independent Test**: no app e na web, informar nome e celular de teste, confirmar o código, chegar autenticado, sair e entrar de novo (quickstart §1).

### Tests for User Story 1 ⚠️

- [X] T021 [P] [US1] Teste de contrato de `requestOtp`, `verifyOtp` e `refreshSession` em `services/identity/src/http/auth.contract.test.ts`.
- [X] T022 [P] [US1] Teste de tempo constante em `services/identity/src/otp/no-enumeration.int.test.ts`: corpo idêntico e diferença de tempo estatisticamente nula entre celular cadastrado e não cadastrado (REQ-IDN-012, SC-002).
- [X] T023 [P] [US1] Teste do desafio em `services/identity/src/otp/challenge.int.test.ts`: 6 dígitos, expiração em 5 min, até 5 tentativas e uso único (`data-model.md` `otp_challenge.code_hmac`, `otp_challenge.attempts`, `otp_challenge.expires_at`, `otp_challenge.state`; REQ-IDN-010).
- [X] T024 [P] [US1] Teste dos limites em `services/identity/src/otp/rate-limit.int.test.ts`:
  - 60 s entre pedidos;
  - 5 por hora e 10 por dia por número;
  - 20 por hora por IP;
  - limite por prefixo;
  - Turnstile a partir do 2º pedido (REQ-IDN-011).
- [X] T025 [P] [US1] Teste E2E em `apps/consumer-web/e2e/otp-login.spec.ts` (Playwright e axe) e teste RNTL em `apps/consumer-mobile/__tests__/otp-login.test.tsx`: etapa 1 completa e retorno à ação de origem; "reenviar" só habilita após 60 s; depois de 3 falhas de entrega registradas pelo webhook do provedor, a tela mostra o contato do suporte (edge case "SMS que não chega").

### Implementation for User Story 1

- [X] T026 [US1] Implementar o desafio OTP em `services/identity/src/otp/challenge.ts`: código CSPRNG, `code_hmac`, `phone_hmac` sem número em claro e IP truncado (`data-model.md` `otp_challenge.phone_hmac`, `otp_challenge.ip_trunc`).
- [X] T027 [US1] Implementar os limites Redis de janela deslizante (`otp:rl:phone`, `otp:rl:ip`, `otp:rl:prefix`) e a verificação Turnstile em `services/identity/src/otp/rate-limit.ts`.
- [X] T028 [US1] Implementar o envio assíncrono pela fila `identity.otp.send` no `workers`, com resposta HTTP de tempo fixo, em `services/identity/src/otp/send-worker.ts`.
- [X] T029 [US1] Implementar a criação ou entrada da conta na confirmação em `services/identity/src/consumer/stage1.ts`: `consumer` com `profile_stage = 1` e sessão `consumer_app` ou `consumer_web` (`data-model.md` `consumer.profile_stage`, `consumer.state`; REQ-IDN-001/002). Se o celular já tiver um consumidor `pre_registered` (pré-cadastro da 009), a verificação do OTP assume essa conta (vira `active`, mantém o `consumer_id` e os agendamentos) em vez de criar outra; o nome informado pela pessoa prevalece.
- [X] T030 [US1] Implementar `POST /v1/auth/otp/request`, `POST /v1/auth/otp/verify` e `POST /v1/auth/refresh` em `services/identity/src/http/auth.ts`.
- [X] T031 [P] [US1] Implementar as telas C01 e C02 em `apps/consumer-mobile/src/app/(auth)/` (refresh no `expo-secure-store`) e W05 em `apps/consumer-web/src/routes/entrar/`, com Turnstile, contador de 60 s para "reenviar" e contato do suporte após 3 falhas de entrega (lidas do estado de entrega do desafio).
- [X] T032 [US1] Adicionar as métricas de gasto diário e taxa de entrega de SMS e os alertas em `infra/observability/alerts/identity.yml`, com o limite de gasto lido do back-office (REQ-IDN-013).

**Checkpoint**: consumidor entra com OTP no app e na web (quickstart §1).

> **Nota da implementação (2026-11-28)**:
> - Contrato: `refreshSession` ganhou corpo opcional (`refresh_token`, apps); `AuthResult` ganhou `expires_in`, `refresh_expires_in` e `consumer_id`; entraram `GET /v1/auth/otp/{challenge_id}/delivery` (falhas de entrega, mesmo formato para qualquer id) e `POST /v1/webhooks/sms/delivery` (segredo `SMS_WEBHOOK_SECRET`); a resposta do pré-cadastro tem schema (`consumer_id`). Todas aditivas.
> - O desafio guarda também o celular e o nome informados, cifrados (`otp_challenge.phone`, `pending_name`), para criar a conta na confirmação sem nunca gravar o número em claro. O pedido não consulta se a conta existe e responde depois de um tempo mínimo fixo (400 ms).
> - Limites com 30/h por prefixo (DDD + 4 dígitos). Chaves globais no Redis passam por `globalKey()` (`@koovela/platform-tenancy`), aceito pela regra `koovela/no-unprefixed-cache`.
> - Gateway: `/v1/auth/*` e `/v1/webhooks/*` repassados ao `core` (`core-proxy.ts`), com `X-Koovela-Client-Ip` definido pelo gateway; o `kv_csrf` vai no apex da API para o JS da web ler. O SDK web manda cookies e o cabeçalho CSRF (`configureSdk({ web: true })`).
> - T031: as telas ficaram nos caminhos reais dos apps: `apps/consumer-mobile/app/(auth)/{welcome,entrar}.tsx` (C01, C02) e `apps/consumer-web/app/routes/entrar.tsx` (W05, em `app.koovela.com/entrar`). Turnstile na web pelo script do Cloudflare e no app por WebView, só quando a API pede. O cartão "Convite de {estabelecimento}" da C01 depende da atribuição por slug (J1) e entra com ela. O cinza `neutro/500` do protótipo não passa no contraste AA: textos de apoio usam `color.text.secondary`.
> - T032: o teto diário e o custo unitário vêm de `OTP_SMS_DAILY_BUDGET_CENTS` e `OTP_SMS_UNIT_COST_CENTS` até o back-office (spec 021) assumir o ajuste; alertas `OtpSmsSpendAboveBudget`, `OtpSmsSpendNearBudget` (80%) e `OtpSmsDeliveryLow`, com testes no promtool e runbooks.
> - T091: rota interna com `IDENTITY_SERVICE_TOKEN`; o envelope de `identity.consumer.pre_registered.v1` leva `tenant_id` nulo (consumidor é global, como no AsyncAPI).

---

## Phase 4: User Story 2 - Consumidor completa a etapa 2 quando necessário (Priority: P1)

**Goal**: e-mail, CPF e data de nascimento coletados só quando a ação exige, cifrados, únicos e mascarados, com volta à ação.

**Independent Test**: com uma conta de etapa 1, preencher a etapa 2 pelo perfil e conferir os dados mascarados e cifrados (quickstart §2).

### Tests for User Story 2 ⚠️

- [X] T033 [P] [US2] Teste de contrato de `getConsumerProfile` e `updateConsumerProfile` em `services/identity/src/http/consumer.contract.test.ts`.
- [X] T034 [P] [US2] Teste de integração em `services/identity/src/consumer/stage2.int.test.ts`:
  - CPF com dígito inválido é recusado;
  - CPF de outra conta é recusado sem revelá-la (REQ-IDN-005);
  - menor de 18 anos é recusado (REQ-IDN-006);
  - e-mail só vale com `email_verified_at`.

### Implementation for User Story 2

- [X] T035 [US2] Implementar a etapa 2 em `services/identity/src/consumer/stage2.ts`: validação de CPF, unicidade por `cpf_hmac`, idade ≥ 18, confirmação de e-mail por link de uso único (24 h) e `profile_stage = 2` (`data-model.md` `consumer.cpf`, `consumer.birth_date`, `consumer.email`; REQ-IDN-003).
- [X] T036 [US2] Implementar `GET` e `PATCH /v1/consumer/me` com mascaramento de CPF e telefone e o erro `identity.stage2_required` com `return_to`, em `services/identity/src/http/consumer.ts` (REQ-IDN-071).
- [X] T037 [P] [US2] Implementar as telas C09 em `apps/consumer-mobile/src/app/perfil/etapa-2.tsx` e W12 em `apps/consumer-web/src/routes/perfil/etapa-2.tsx`, com volta à ação.

**Checkpoint**: etapa 2 completa e mascarada.

> **Nota da implementação (2026-11-28)**: a etapa 2 fica completa com CPF, nascimento e e-mail **confirmado** (link de uso único, 24 h, tabela `identity_email_verification`, envio pela fila `identity.email.send`). CPF duplicado recebe o mesmo `identity.cpf_invalid` do CPF inválido; CPF e nascimento gravados só mudam pelo suporte (`identity.cpf_locked`, `identity.birth_date_locked`). Novas rotas: `POST /v1/auth/email/confirm`; `identity.stage2_required` sai por `stage2Required(returnTo)` de `@koovela/platform-authz`, com `return_to` no Problem Details (campo opcional novo; o padrão de `code` passou a aceitar dígitos). O gateway repassa `/v1/consumer/*` e `/v1/me/*` com o ator e a credencial `GATEWAY_SERVICE_TOKEN`; o `core` só aceita o ator com ela (`trustedActor`). Telas: `apps/consumer-mobile/app/perfil/etapa-2.tsx` (C09) e `apps/consumer-web/app/routes/{etapa-2,confirmar-email}.tsx` (W12); o resumo do agendamento e as preferências de notificação das telas ficam com as specs 009/012 e 011.

---

## Phase 5: User Story 4 - Permissões declarativas, testadas célula por célula (Priority: P1)

**Goal**: matriz `permissions.yaml` como fonte única. Dela saem `can()` e um teste por célula; o CI bloqueia qualquer divergência e nega ação sem célula.

**Independent Test**: `pnpm rbac:generate && pnpm test --filter authz` mostra todas as células verdes; mudar uma célula sem atualizar a matriz faz o CI falhar (quickstart §4).

### Tests for User Story 4 ⚠️

- [X] T038 [P] [US4] Teste do gerador em `packages/platform/authz/src/__tests__/generator.test.ts`: YAML válido pelo `permissions.schema.json`; um teste por célula `(papel × ação × escopo)`; papel ausente = `deny`; `pending: PEN-##` gera `deny`.
- [X] T039 [P] [US4] Teste de `can()` em `packages/platform/authz/src/can.test.ts`:
  - `allow_scoped` respeita `data-model.md` `tenant_membership.branch_scope`;
  - `allow_if_granted` respeita `tenant_membership.grants`;
  - os papéis se somam;
  - recurso de outro escopo → 404 e ação sem permissão → 403 (REQ-IDN-052/056).
- [X] T040 [P] [US4] Teste do verificador de contratos em `tools/contracts-check/__tests__/rbac-actions.test.ts`: operação do OpenAPI sem `x-koovela-action`, ou com ação fora da matriz, falha o `pnpm contracts:check`.

### Implementation for User Story 4

- [X] T041 [US4] Escrever `packages/contracts/rbac/permissions.yaml` (versão 1) derivado da DF 7. Inclui as ações desta spec e das 001/002 com os 9 papéis e as células especiais:
  - `manager.billing.view` e `manager.loyalty.configure` como `allow_if_granted` (PEN-03, REQ-IDN-053);
  - `care_note.read` conforme REQ-IDN-054;
  - ações `allow_in_support_session` conforme REQ-IDN-063;
  - `team.revoke_sessions` permitida só ao Proprietário (REQ-IDN-032).
- [X] T042 [US4] Implementar o gerador `pnpm rbac:generate` em `packages/platform/authz/src/generator/`: tipos TypeScript, `can(actor, action, resource)` e um arquivo Vitest por ação em `packages/platform/authz/src/generated/__tests__/`.
- [X] T043 [US4] Implementar o plugin `services/gateway/src/plugins/authz.ts`:
  - lê o `x-koovela-action` da rota;
  - monta o contexto de autorização pelo cache `authz:{person_id}:{tenant_id}:v{version}` (`data-model.md` `tenant_membership.version`);
  - aplica 404 ou 403;
  - exige reautenticação nas ações `sensitive` (`data-model.md` `session.auth_time` e `session.mfa_at` há no máximo 5 min, senão `identity.step_up_required`; REQ-IDN-022);
  - registra a negação com a versão da matriz.
- [X] T044 [US4] Implementar a regra `rbac-actions` em `tools/contracts-check/` e torná-la parte de `pnpm contracts:check` no `.github/workflows/pr.yml` (REQ-IDN-051, SC-003).
- [X] T045 [US4] Implementar a auditoria automática das ações `audit: true` em `privileged_action_log` no plugin `authz`, mais um teste que falha se um endpoint administrativo não registrar (`data-model.md` `privileged_action_log.action`, `privileged_action_log.result`; REQ-IDN-080).

**Checkpoint**: autorização declarativa e testada célula por célula.

> **Nota da implementação (2026-11-28)**: matriz v1 com 57 ações (desta spec, das 001/002 e as linhas da DF 7 para as specs seguintes; PEN-03 e PEN-10 resolvidas pelas REQ-IDN-053/054). O schema ganhou o escopo `internal` (só credencial de serviço) e as operações da 001/002 receberam `x-koovela-action`. `pnpm rbac:generate` gera a matriz tipada, o índice rota → ação dos OpenAPI e um arquivo de teste por ação (um caso por célula, mais o caso fora do escopo); `pnpm contracts:check` (no `pr.yml`) junta a regra `rbac-actions` e a conferência de que o gerado está em dia. O contexto de autorização vem do `identity` por `GET /v1/internal/identity/authz-context` (credencial do gateway) e fica 60 s no Redis em `authz:{tipo}:{sujeito}:{tenant}:{sessão de suporte}`, em vez da chave com `v{version}` do data-model (o gateway não conhece a versão sem consultar; a queda de sessão em até 1 min continua pela lista de revogação). O gateway decide pela ação (403/404/401, reautenticação ≤ 5 min); a decisão fina por filial e dono é do domínio com o mesmo `can()`. O registro das ações `audit` vai para `POST /v1/internal/identity/privileged-actions` antes do repasse, e a falha do registro barra a ação (503).

---

## Phase 6: User Story 3 - Equipe do estabelecimento entra com segurança (Priority: P1)

**Goal**: e-mail confirmado, senha forte ou passkey, segundo fator obrigatório para toda a equipe, convites, papéis por tenant, último Proprietário protegido e troca de tenant ativo.

**Independent Test**: criar uma Proprietária, ativar o segundo fator, convidar uma Recepção, aceitar em outro navegador e conferir o que cada uma vê (quickstart §3).

### Tests for User Story 3 ⚠️

- [X] T046 [P] [US3] Teste de contrato de `staffLogin`, `staffMfa`, `passkeyOptions`, `passkeyVerify`, `stepUp`, `switchTenant`, `inviteTeamMember`, `updateTeamMember`, `removeTeamMember` e `acceptInvitation` em `services/identity/src/http/staff.contract.test.ts`.
- [X] T047 [P] [US3] Teste de credenciais em `services/identity/src/staff/credentials.int.test.ts`:
  - senha com menos de 12 caracteres ou vazada (HIBP *range*, com lista local de fallback) é recusada;
  - argon2id;
  - 10 falhas → bloqueio de 15 min e e-mail (`data-model.md` `staff_account.failed_logins`, `staff_account.locked_until`; REQ-IDN-020/026).
- [X] T048 [P] [US3] Teste do segundo fator em `services/identity/src/staff/mfa.int.test.ts`:
  - sem `mfa_enrolled_at` não há acesso a dados;
  - TOTP com janela ±1;
  - 10 códigos de recuperação de uso único;
  - passkey conta como dois fatores (`data-model.md` `staff_account.mfa_enrolled_at`, `recovery_code.used_at`; REQ-IDN-021/027, SC-006).
- [X] T049 [P] [US3] Teste da equipe em `services/identity/src/team/team.int.test.ts`:
  - convite de 7 dias e uso único (`data-model.md` `invitation.expires_at`, `invitation.state`);
  - remover o último Proprietário é recusado (REQ-IDN-025);
  - remover um papel encerra as sessões afetadas em ≤ 1 min (REQ-IDN-032, SC-007);
  - `switch-tenant` emite uma nova credencial (REQ-IDN-023);
  - o Proprietário encerra as sessões de um membro sem remover o papel, e elas caem em ≤ 1 min (REQ-IDN-032);
  - a lista da equipe mostra quem aceitou cada convite e quando (`data-model.md` `invitation.accepted_by_person_id`, `invitation.accepted_at`).
- [X] T050 [P] [US3] Teste E2E em `apps/tenant-web/e2e/staff-auth.spec.ts`: entrar, cadastrar MFA, convidar, aceitar e ver só a filial do escopo, com axe.

### Implementation for User Story 3

- [X] T051 [US3] Implementar as contas de equipe em `services/identity/src/staff/{account,password,lockout}.ts`: e-mail confirmado, argon2id com parâmetros OWASP (`data-model.md` `staff_account.password_hash`, NULL só quando a conta usa apenas passkey), HIBP *range* com fallback e bloqueio (research R4).
- [X] T052 [US3] Implementar o segundo fator em `services/identity/src/staff/{totp,webauthn,recovery}.ts`: TOTP (`otplib`), passkey (`@simplewebauthn/server`) e 10 códigos de recuperação com argon2id (`data-model.md` `staff_account.mfa_totp_secret`, `webauthn_credential.sign_count`).
- [X] T053 [US3] Implementar convites, papéis e escopo em `services/identity/src/team/{invitations,memberships}.ts`:
  - token de uso único guardado como hash;
  - verificação transacional do último Proprietário com `SELECT … FOR UPDATE`;
  - incremento de `tenant_membership.version`;
  - evento `identity.staff.changed`, que invalida o cache e revoga as sessões (research R10);
  - no aceite, cria a `person` global e a `staff_account` ou reaproveita as existentes do mesmo e-mail verificado (REQ-IDN-007), e grava `invitation.accepted_by_person_id` e `invitation.accepted_at`;
  - revogação das sessões de um membro pelo Proprietário, sem remover o papel (REQ-IDN-032).
- [X] T054 [US3] Implementar as rotas `/v1/auth/staff/*`, `/v1/auth/passkey/*`, `/v1/auth/step-up`, `/v1/auth/switch-tenant`, `/v1/tenant/team/*` (inclusive `DELETE /v1/tenant/team/members/{membership_id}/sessions`, ação `team.revoke_sessions`) e `/v1/invitations/{token}/accept` em `services/identity/src/http/staff.ts`.
- [X] T055 [US3] Implementar `pnpm koovela staff create-owner --tenant --email` em `tools/koovela-cli/src/commands/staff.ts`, criando `person`, `staff_account` e o vínculo `owner` pelo mesmo caminho do aceite de convite (REQ-IDN-007).
- [X] T056 [P] [US3] Implementar as telas do `tenant-web`: entrar, segundo fator, recuperação e aceite de convite em `apps/tenant-web/src/routes/auth/`, e equipe e papéis (P15) em `apps/tenant-web/src/routes/equipe/`, com quem aceitou e quando, revogar convite pendente e "encerrar sessões" por membro. As telas sem protótipo seguem os componentes da 001.
- [X] T057 [P] [US3] Implementar entrar e segundo fator no `pro-mobile` em `apps/pro-mobile/app/(auth)/`, com passkey via `react-native-passkey` e refresh no `expo-secure-store`.

**Checkpoint**: equipe entra com segundo fator e vê só o que o papel permite.

> **Nota da implementação (2026-11-28, telas)**: o protótipo não tem frames próprios de entrar da equipe, segundo fator, códigos de recuperação e aceite de convite. As telas foram montadas com os componentes da página 01 · Fundamentos e Componentes (Logo 2:220, Campo 3:33, Botão 3:19, Selo de status 3:57) sobre o cartão de entrada da W05 (47:191) na web e o layout da C02 (5:41) no app, com códigos `W05-staff-*` nas telas da web. Pendência: desenhar os frames dedicados e trocar os códigos. Caminhos reais: `apps/tenant-web/app/routes/{entrar,convite,team}.tsx` e `app/auth/flow.tsx`; `apps/pro-mobile/app/(auth)/entrar.tsx`. A P15 (13:1926) traz só o que é desta spec (membro, papel, filiais, situação do convite com quem aceitou e quando, encerrar sessões, remover, revogar convite); vínculo, comissão, ocupação e avaliação são das specs 007/016. O QR do TOTP é gerado no navegador (`qrcode` 1.5.4); no app, a chave e o link `otpauth://` abrem o autenticador. Passkey no app nativo exige registrar a origem do app (hash do certificado Android / domínio associado iOS) no RP, a configurar com a publicação do app.

> **Nota da implementação (2026-11-28, backend)**: entrada em duas etapas com desafio de segundo fator (`identity_mfa_challenge`, 5 min, até 5 tentativas; acrescentada ao data-model), TOTP com janela ±1 e sem reuso do passo (`staff_account.mfa_totp_last_step`), 10 códigos de recuperação com argon2id, passkey pelo `@simplewebauthn/server` (RP = domínio canônico do ambiente). Senha: argon2id OWASP e HIBP *range*, com fallback para as senhas de 12+ caracteres da lista NCSC das 100 mil mais usadas (só esse recorte, porque as menores já são recusadas; guardadas como SHA-1). Contrato ampliado (aditivo): cadastro do TOTP (`/v1/auth/staff/mfa/totp/{enroll,confirm}`), corpos de passkey e step-up, `GET /v1/tenant/team` (ação nova `team.view`), `DELETE /v1/tenant/team/invitations/{id}` e o corpo do aceite. O aceite cria a pessoa e a conta (e-mail confirmado pelo próprio link) e devolve o desafio de cadastro do segundo fator; e-mail com conta só ganha o vínculo. Troca de tenant e step-up emitem nova sessão e derrubam a anterior. Mudança de vínculo apaga o cache de autorização do gateway no Redis. `pnpm koovela staff create-owner` passa pela rota interna `POST /v1/internal/identity/owners` (credencial `IDENTITY_SERVICE_TOKEN`), que cria um convite de Proprietário: o mesmo caminho do aceite. Avisos por e-mail (bloqueio, convite) pela fila `identity.email.send`.

---

## Phase 7: User Story 6 - Gateway resolve identidade e tenant na borda (Priority: P2)

**Goal**: o tenant vem só da credencial (equipe e suporte) ou do slug (consumidor e público). Qualquer `tenant_id` enviado pelo cliente é ignorado, e a suíte de isolamento passa a usar credenciais reais.

**Independent Test**: requisições como A com `tenant_id` de B no corpo, no cabeçalho e na query são ignoradas, e recursos de B respondem 404 (quickstart §5).

### Tests for User Story 6 ⚠️

- [X] T058 [P] [US6] Teste do plugin em `services/gateway/src/plugins/tenant-resolution.test.ts`: `tid` do token para equipe e suporte; slug em `/v1/public/{slug}/…` e `/v1/consumer/businesses/{slug}/…` resolvido pela projeção `koovela_projections.business_slug`; `tenant_id` em corpo, cabeçalho ou query descartado (REQ-IDN-040).
- [X] T059 [P] [US6] Casos de isolamento com credenciais reais em `services/identity/src/isolation.cases.ts`: equipe de tenants diferentes, consumidor, e Gestão sem sessão de suporte → 404 (REQ-IDN-042, SC-004); a mesma pessoa com conta de consumidor e conta de equipe: a credencial de consumidor não alcança nada do painel e a de equipe não alcança os dados de consumidor, sem nenhuma permissão herdada (edge case "mesma pessoa como consumidora e como equipe").

### Implementation for User Story 6

- [X] T060 [US6] Implementar `services/gateway/src/plugins/tenant-resolution.ts`, que preenche o `TenantContext` da 002 uma única vez por requisição.
- [X] T061 [US6] Criar a migração da projeção `koovela_projections.business_slug` em `services/identity/migrations/0002_business_slug_projection.ts` (dono de escrita: 005) e a fixture de teste em `packages/testing/tenants/src/slugs.ts`.
- [X] T062 [US6] Atualizar o harness de `packages/testing/isolation` para emitir credenciais reais por papel e tenant, em `packages/testing/isolation/src/credentials.ts`.

**Checkpoint**: tenant só da borda; isolamento com credenciais reais.

> **Nota da implementação (2026-11-28)**: a projeção segue o data-model da spec 005 (§3, dono `tenancy`), não o caminho da T061: tabela `koovela_projections.tenancy_business_slug` em `services/tenancy/migrations/0004_business_slug_projection.ts`, com grant só de `SELECT` ao role do gateway (`READERS` em `infra/migrations/src/grants.ts`); a fixture de slugs está em `packages/testing/tenants/src/slugs.ts`. O gateway descarta o `X-Tenant-Id` do cliente, resolve o tenant (credencial para equipe e suporte, slug para `/v1/public/{slug}/…` e `/v1/consumer/businesses/{slug}/…`, cache de 5 min em `slug:{slug}`) e o repassa ao `core`, que só aceita o tenant junto com a credencial do gateway (`trustedTenant`). Os casos de isolamento do identity rodam gateway → core → MySQL com credenciais reais (`packages/testing/isolation/src/credentials.ts`), em `services/identity/src/identity.isolation.int.test.ts`.

---

## Phase 8: User Story 7 - Contas da Gestão (Priority: P2)

**Goal**: contas Suporte, Financeiro/Ops, Comercial/Growth e SRE, criadas e desativadas só pelo SRE, com segundo fator e sem acesso a dados de tenant fora de uma sessão de suporte.

**Independent Test**: criar uma conta de Suporte, confirmar que vê "Impersonation" e não vê "Schemas", e desativá-la (as sessões caem) (quickstart §7).

### Tests for User Story 7 ⚠️

- [X] T063 [P] [US7] Teste de contrato de `createPlatformAdmin` e `deactivatePlatformAdmin` em `services/identity/src/http/platform-admins.contract.test.ts`.
- [X] T064 [P] [US7] Teste de integração em `services/identity/src/platform-admins/admins.int.test.ts`:
  - só o SRE cria e desativa (REQ-IDN-028);
  - perfis de `data-model.md` `platform_admin_profile.profile` e `platform_admin_profile.support_level`;
  - desativação revoga as sessões em ≤ 1 min;
  - nenhum perfil lê dados de tenant sem sessão de suporte (REQ-IDN-055).

### Implementation for User Story 7

- [X] T065 [US7] Implementar as contas da Gestão em `services/identity/src/platform-admins/admins.ts` (`staff_account.kind = platform_admin` e `platform_admin_profile`), com evento `identity.platform_admin.changed` e lembrete de rotação de segredos na desativação.
- [X] T066 [US7] Implementar as rotas `/v1/admin/platform-admins*` em `services/identity/src/http/platform-admins.ts` e o comando de bootstrap do primeiro SRE em `tools/koovela-cli/src/commands/staff.ts`.
- [X] T067 [P] [US7] Implementar no `admin-web` a entrada com segundo fator em `apps/admin-web/src/routes/auth/`, a tela de contas da Gestão em `apps/admin-web/src/routes/contas/` e o menu filtrado por perfil pela matriz.
- [X] T068 [US7] Ligar a tela G03 da 002 à permissão "Provisionar schema" da matriz, além do Cloudflare Access, em `services/tenancy/src/http/admin.ts` (REQ-TEN-052).

**Checkpoint**: Gestão com contas próprias e perfis.

> **Nota da implementação (2026-11-28)**: a conta da Gestão nasce `invited`, sem senha; o link de ativação (uso único, 72 h, `POST /v1/auth/staff/activate`) define a senha e abre o cadastro obrigatório do segundo fator no back-office. O SRE é conferido de novo no domínio (além da matriz); o último SRE ativo não pode ser desativado (`identity.last_sre`); a desativação derruba as sessões da conta e as de suporte abertas por ela e publica `rotate_secrets_reminder` no evento. Contrato ampliado (aditivo): `GET /v1/admin/platform-admins` (`platform_admin.list`), `GET /v1/admin/me` (`platform_admin.me`, para o menu) e a rota interna de bootstrap `POST /v1/internal/identity/platform-admins` (`pnpm koovela staff create-sre`). Menu do back-office filtrado pela matriz em `apps/admin-web/app/menu.ts` (entrada `@koovela/platform-authz/matrix`, segura para o navegador); telas em `apps/admin-web/app/routes/{entrar,ativar,contas}.tsx`, montadas com os componentes do protótipo (sem frame próprio), e o fluxo de entrada compartilhado com o painel em `packages/ui-web/src/auth/StaffAuth.tsx`. G03: o gateway exige, além do Cloudflare Access, a credencial da Gestão com `ops.tenancy.*` e repassa o ator; o `tenancy` recusa sem o ator da Gestão quando a credencial do gateway está configurada.

---

## Phase 9: User Story 5 - Sessão de suporte (impersonation) auditada e visível (Priority: P2)

**Goal**: sessão de suporte com justificativa, prazo, só as ações permitidas, registro de cada ação, faixa de aviso e e-mail ao Proprietário, e encerramento pelo tenant.

**Independent Test**: abrir uma sessão num tenant sintético, executar uma ação permitida, deixar expirar e conferir o aviso e a lista no painel do Proprietário (quickstart §6).

### Tests for User Story 5 ⚠️

- [X] T069 [P] [US5] Teste de contrato de `openSupportSession`, `listTenantSupportSessions`, `getActiveSupportSession` e `endSupportSessionByTenant` em `services/identity/src/http/support.contract.test.ts`.
- [X] T070 [P] [US5] Teste de integração em `services/identity/src/support-sessions/support.int.test.ts`:
  - justificativa com menos de 20 caracteres é recusada (`data-model.md` `support_session.justification`);
  - 30 min por padrão e no máximo 60, sem renovação (`support_session.expires_at`);
  - ações fora de `allow_in_support_session` são negadas, inclusive anotação, recebedor, estorno, papéis e segundo fator (REQ-IDN-063);
  - cada requisição gera uma linha em `privileged_action_log` (REQ-IDN-061);
  - tenant suspenso → `support_session.read_only`;
  - não existe sessão de suporte em conta de consumidor (REQ-IDN-064);
  - conta que não é Suporte nem SRE não abre sessão (`data-model.md` `support_session.agent_account_id`; REQ-IDN-060).
- [X] T071 [P] [US5] Teste E2E em `apps/tenant-web/e2e/support-banner.spec.ts`: faixa visível durante a sessão, lista com ações e encerramento pela Proprietária (SC-005).

### Implementation for User Story 5

- [X] T072 [US5] Implementar a abertura, o token `kind = support` com `tid` e `ss_id` até o fim, o encerramento e a expiração (tarefa no `workers`) em `services/identity/src/support-sessions/{open,end,expire}.ts` (`data-model.md` `support_session.end_reason`).
- [X] T073 [US5] Estender os plugins `authn` e `authz` do gateway para `kind = support`: só as ações `allow_in_support_session` e leitura de configurações, e registro de cada requisição em `services/gateway/src/plugins/authz.ts`.
- [X] T074 [US5] Implementar as rotas `/v1/admin/support-sessions` e `/v1/tenant/support-sessions*` em `services/identity/src/http/support.ts`, e o e-mail ao Proprietário na abertura.
- [X] T075 [P] [US5] Implementar a tela G05 (Impersonation) em `apps/admin-web/src/routes/impersonation/`.
- [X] T076 [P] [US5] Implementar no `tenant-web` a faixa de aviso (consulta a cada 30 s e no foco da aba) em `apps/tenant-web/src/components/SupportBanner.tsx` e a lista de sessões com encerramento (P26) em `apps/tenant-web/src/routes/configuracoes/sessoes-suporte/`.

**Checkpoint**: impersonation auditada e visível ao tenant.

> **Nota da implementação (2026-11-28)**: abertura só por Suporte ou SRE ativos e com segundo fator; `support_session.open` virou ação `sensitive` (a G05 pede "Confirmar com MFA": a tela faz o step-up e repete). A G05 do protótipo tem a escolha de escopo, então a abertura aceita `scope` (`read`, padrão, ou `read_write`); tenant suspenso força leitura. O `identity` mantém a projeção `identity_suspended_tenant` pelos eventos `tenancy.tenant.{suspended,reactivated,archived}.v1` (fila `identity.tenant-state`). O gateway grava registro privilegiado de toda requisição com `kind = support` e nega escrita quando `read_only`. O refresh da credencial de suporte para no fim da sessão. A justificativa recusa e-mail e CPF/CNPJ. Contrato ampliado (aditivo): esquema `SupportSession`, `GET /v1/admin/support-sessions` (sessões do atendente), `POST /v1/admin/support-sessions/{id}/end` (`support_session.end_by_agent`). E-mail ao Proprietário (template `support_opened`). Expiração pela tarefa `support-session-expiry` do `workers` (1 min). Telas: G05 em `apps/admin-web/app/routes/impersonation.tsx`; faixa em `apps/tenant-web/app/components/SupportBanner.tsx` (30 s e foco); lista e encerramento em `apps/tenant-web/app/routes/support-sessions.tsx` (`/settings/support-sessions`, seção da P26).

---

## Phase 10: User Story 8 - Excluir a própria conta e gerenciar sessões (Priority: P3)

**Goal**: exclusão da conta pelo app e pela web com OTP, aparelhos conectados, troca de número e proteção contra celular reciclado.

**Independent Test**: pedir a exclusão pelo app, confirmar que as sessões caem e que o celular não entra mais na conta antiga (quickstart §8).

### Tests for User Story 8 ⚠️

- [X] T077 [P] [US8] Teste de contrato de `requestAccountDeletion`, `listMySessions` e `revokeMySession` em `services/identity/src/http/me.contract.test.ts`.
- [X] T078 [P] [US8] Teste de integração em `services/identity/src/consumer/deletion.int.test.ts`:
  - exclusão confirmada por OTP (`otp_challenge.purpose = account_deletion`) → `consumer.state = deactivated`, sessões revogadas e linha em `erasure_request` (`data-model.md` `erasure_request.state`; REQ-IDN-070);
  - aviso quando há agendamentos futuros (*stub* da 009).
- [X] T079 [P] [US8] Teste dos casos de borda em `services/identity/src/consumer/phone-edge.int.test.ts`:
  - troca de número com OTP nos dois números, ou e-mail verificado com data de nascimento;
  - aparelho novo em conta com etapa 2 e mais de 180 dias sem acesso pede a data de nascimento;
  - celular reciclado não toma a conta (REQ-IDN-072, SC-009).

### Implementation for User Story 8

- [X] T080 [US8] Implementar a exclusão em `services/identity/src/consumer/deletion.ts` e a troca de número e a verificação de aparelho novo em `services/identity/src/consumer/phone-change.ts` (research R11). A troca de número publica `identity.consumer.phone_changed.v1` (só identificadores) para a 011 refazer os destinos dos avisos programados.
- [X] T081 [US8] Implementar `GET /v1/me/sessions`, `DELETE /v1/me/sessions/{session_id}` e `POST /v1/consumer/me/deletion` em `services/identity/src/http/me.ts`, com aparelho e país vindos de `CF-IPCountry` (`data-model.md` `session.device_name`, `session.country`).
- [X] T082 [P] [US8] Implementar o perfil com aparelhos conectados e "excluir conta" em até 3 toques (C18 em `apps/consumer-mobile/src/app/perfil/` e W20 em `apps/consumer-web/src/routes/perfil/`) (SC-008).
  - Nota: além das rotas da T081, entraram `POST /v1/consumer/me/deletion/otp` e a troca de número (`POST /v1/consumer/me/phone` e `/confirm`, ação `consumer.phone.change`), aditivas no contrato. Agendamentos futuros vêm de um stub (`noFutureAppointments`) até a 009. C18 em `apps/consumer-mobile/app/(tabs)/profile.tsx` + `app/perfil/{aparelhos,excluir}.tsx`; W20 em `apps/consumer-web/app/routes/profile.tsx`. Notificações, meios de pagamento, favoritos e "Baixar meus dados" ficam com 011/012/031/022.

**Checkpoint**: autosserviço do consumidor sobre conta e sessões.

---

## Phase 11: Polish & Cross-Cutting Concerns

- [X] T083 [P] Teste de segurança em `services/identity/src/__tests__/account-takeover.int.test.ts`: reutilização de token, enumeração e celular reciclado não tomam nenhuma conta (SC-009).
  - Nota: `services/identity/src/__tests__/account-takeover.int.test.ts` (5 casos).
- [X] T084 [P] Teste de tempo da etapa 1 em `apps/consumer-web/e2e/stage1-timing.spec.ts`: do pedido à conta autenticada em ≤ 90 s no p90 da execução sintética (SC-001).
  - Nota: execução sintética (API simulada, SMS como atraso configurável); p90 local 5,3 s. O tempo real do SMS entra na T089.
- [X] T085 [P] Teste de desempenho do gateway em `services/gateway/bench/authz.bench.ts`: autenticação e autorização em ≤ 5 ms p95 com cache.
  - Nota: `pnpm --filter @koovela/gateway bench`; p95 local 0,41 ms (verificação Ed25519 + rota → ação → can(), cache em memória).
- [X] T086 [P] Painel Grafana "Identity" em `infra/observability/dashboards/identity.json`: OTP pedidos e entregues, gasto de SMS, bloqueios, sessões revogadas e sessões de suporte.
  - Nota: o painel ficou em `infra/observability/grafana/dashboards/identity.json`, a pasta que o Grafana já provisiona; métricas novas `identity_staff_lockouts_total`, `identity_sessions_revoked_total{reason}` e `identity_support_sessions_total{event}`.
- [X] T087 [P] Escrever os runbooks `docs/ops/runbooks/{sms-nao-chega,recuperacao-segundo-fator,rotacao-chaves-identity}.md`. A recuperação sem códigos é feita pelo suporte e registrada como ação privilegiada (REQ-IDN-027).
  - Nota: a recuperação pelo suporte ganhou a ação `staff.mfa.reset` (Suporte e SRE, sensível e auditada) e a rota `POST /v1/admin/staff/{account_id}/mfa-reset` (aditiva), com teste em `staff/mfa-reset.int.test.ts` e o evento `identity.staff.mfa_reset.v1`. A tela no back-office fica para a 021.
- [X] T088 Registrar em `docs/design/telas-sem-prototipo-003.md` as telas sem código no Figma (entrar da equipe, segundo fator, recuperação, aceite de convite, contas da Gestão e faixa de suporte) para desenho antes da revisão final da interface.
- [ ] T089 Executar o [quickstart.md](./quickstart.md) inteiro em staging e registrar o resultado em `docs/ops/decisions/validacao-003.md`.
  - Pendente (2026-11-28): precisa de staging no ar; não executado.
- [ ] T090 [P] Implementar a retenção em `services/identity/src/retention/purge.ts` (job diário no `workers`, em lotes): apaga `otp_challenge` com `created_at` há mais de 30 dias (`data-model.md` `otp_challenge.ip_trunc`, retenção 30 dias) e `session` encerradas ou expiradas há mais de 90 dias, com seus `refresh_token` (`data-model.md` `session.revoked_at`, `session.idle_expires_at`, retenção 90 dias); teste em `services/identity/src/retention/purge.int.test.ts` e métrica de linhas apagadas (CONST IV).
  - Prazos e ação ao vencer lidos da tabela de retenção da 022 (`getRetentionRules`, com cache; categorias registradas em `packages/contracts/privacy/holder-ports.yaml`); os números desta tarefa são só os valores iniciais do seed da 022. O job roda pelo `applyRetention` do `HolderDataPort` do domínio, disparado pela 022 (T040 da 022), e nenhum prazo fica no código (CONST 8; análise da 022, 2026-11-27).
  - Bloqueada (2026-11-28): depende de `getRetentionRules`/`HolderDataPort` da 022, que ainda não existem; sem eles o prazo ficaria no código (CONST 8).
- [X] T091 [US1] Implementar o pré-cadastro em `services/identity/src/consumer/pre-register.ts` e a rota interna `POST /v1/internal/identity/consumers/pre-register` (só credencial de serviço; nome e celular, sem OTP): cria `consumer.state = pre_registered` ou devolve o existente do mesmo `phone_hmac`, sem revelar dados de outro tenant; publica `identity.consumer.pre_registered.v1`. Teste em `services/identity/src/consumer/pre-register.int.test.ts`: pré-cadastro não autentica; OTP do mesmo celular assume a conta; dois tenants pré-cadastrando o mesmo celular apontam para o mesmo `consumer_id` (contrato pedido pela spec 009, REQ-AGE-041/042).
- [ ] T092 [P] Consumir `backoffice.consumer_block.changed` (021) em `services/identity/src/blocks/consumer-block.ts`: `blocked` impede login de agendamento, novos agendamentos e resgates (resposta `identity.account_blocked` com o motivo genérico e o link de revisão); `unblocked` libera; o bloqueio vale na plataforma inteira, mas nunca altera vínculos de colaborador em tenants. Teste em `services/identity/src/blocks/consumer-block.int.test.ts`.
  - Bloqueada (2026-11-28): o evento `backoffice.consumer_block.changed` ainda não tem contrato (021 não implementada).
- [X] T093 [P] Publicar `identity.consumer.app_first_seen.v1` em `services/identity/src/sessions/app-first-seen.ts` no primeiro login de um consumidor pelo app (consumer-mobile), com `consumer_id`, `first_booking_channel` (`web` \| `app` \| `none`) e data, sem PII, para a taxa de instalação e o web → app do BI (023). Teste: o segundo login não publica de novo.
  - Nota: marca `identity_consumer.app_first_seen_at` (coluna nova na 0001); o canal do primeiro agendamento vem de uma porta (`noBookingsYet` → `none`) até a 009.

---

## Phase 12: Correção de 2026-11-29 — conta de equipe pela própria pessoa (pedida pelo `/speckit-analyze` da 005)

**Goal**: a pessoa cria a própria conta de equipe para cadastrar o negócio na 005; a sessão sem tenant só alcança o onboarding, a troca de tenant e as próprias sessões; o `tenancy` cria o vínculo de Proprietário no tenant novo sem convite (REQ-IDN-082..084).

**Independent Test**: criar a conta pelo painel, confirmar o e-mail, cadastrar o segundo fator, entrar sem tenant (só troca de tenant e sessões respondem), receber o vínculo de Proprietário pela rota interna e trocar para o tenant novo.

### Testes (escrever primeiro; devem falhar)

- [X] T094 [P] Teste de contrato de `signupStaff`, `confirmStaffSignup` e `grantTenantOwner` em `services/identity/src/http/signup.contract.test.ts`.
- [X] T095 [P] Teste de integração em `services/identity/src/staff/signup.int.test.ts`:
  - resposta e tempo iguais para e-mail com e sem conta; quem já tem conta recebe o aviso para entrar, sem link de cadastro (REQ-IDN-082);
  - senha fraca ou vazada recusada (REQ-IDN-020);
  - limites e anti-robô do OTP com o e-mail no lugar do celular (REQ-IDN-011);
  - confirmação cria `person` e `staff_account` (`data-model.md` `staff_signup.state`, `staff_signup.expires_at`), publica `identity.staff.signed_up.v1` e devolve o desafio de cadastro do segundo fator; link usado, vencido ou substituído é recusado;
  - pedido novo do mesmo e-mail substitui o pendente.
- [X] T096 [P] Teste de integração em `services/identity/src/authz/no-tenant.int.test.ts`: conta de equipe sem tenant ativo recebe só o papel `staff_no_tenant`; com ele, `session.switch_tenant` e `self.sessions.*` são permitidos e qualquer ação de tenant é negada; depois do vínculo, a troca para o tenant novo funciona e o cache de autorização é apagado (REQ-IDN-083).
- [X] T097 [P] Teste de integração em `services/identity/src/team/tenant-owner.int.test.ts`: `grantTenantOwner` cria `owner` (e `professional` quando pedido), repetir não duplica, tenant que já tem Proprietário responde 409, conta inexistente ou da Gestão responde 404, sem credencial de serviço responde 401; registro na trilha e `identity.staff.joined.v1` (REQ-IDN-084).

### Implementação

- [X] T098 Migração `services/identity/migrations/0003_staff_signup.ts` (`data-model.md` `staff_signup`) e o cadastro em `services/identity/src/staff/signup.ts`: pedido com Turnstile e limites do OTP, e-mail pela fila `identity.email.send` (modelos `staff_signup` e `staff_signup_existing`), confirmação na mesma transação que cria pessoa, conta e desafio do segundo fator; rotas públicas em `services/identity/src/http/staff.ts`; a retenção (T090) apaga os pendentes vencidos.
  - Nota (2026-11-29): a migração ficou `0002_staff_signup.ts` (a 0002 do `identity` estava livre, porque a projeção de slugs foi para o `tenancy`). A limpeza dos pedidos vencidos fica com a retenção (T090, ainda aberta).
- [X] T099 Papel técnico `staff_no_tenant` na matriz (`packages/contracts/rbac/permissions.{schema.json,yaml}`, `packages/platform/authz`) com células em `session.switch_tenant` e `self.sessions.*`, e no contexto de autorização (`services/identity/src/authz/context.ts`) para conta de equipe ativa sem tenant ativo; na trilha da 004, o perfil desse papel é `none`; `pnpm rbac:generate`.
- [X] T100 Rota interna `POST /v1/internal/identity/tenant-owners` em `services/identity/src/http/internal.ts` e `services/identity/src/team/tenant-owner.ts`: credencial de serviço do `tenancy`, idempotente, auditada (`internal.identity.tenant_owner_grant` com `audit_category`, cenário em `audit-coverage.scenarios.ts`), apaga o cache de autorização da pessoa.
- [X] T101 [P] Telas no painel em `apps/tenant-web/app/routes/criar-conta.tsx` e `apps/tenant-web/app/routes/confirmar-conta.tsx` (Figma O01, parte da conta), usando `packages/ui-web/src/auth/StaffAuth.tsx` para o cadastro do segundo fator; entrada sem tenant leva à escolha de tenant ou ao onboarding (a tela do onboarding é da 005); SDK regenerado.
  - Nota: o Turnstile passou a ser componente do `ui-web`, compartilhado com a W05 do consumidor. Depois do segundo fator, a conta sem tenant vai para `/onboarding/o01`, que a 005 implementa.
- [X] T102 [P] Teste E2E em `apps/tenant-web/e2e/staff-signup.spec.ts`: criar conta, confirmar, cadastrar o segundo fator e chegar sem tenant, com axe.

**Checkpoint**: a 005 pode começar o onboarding com uma pessoa sem conta.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (1)** → **Foundational (2)** → histórias.
- **US1** (OTP) depende só da fase 2.
- **US2** (etapa 2) depende de US1, porque precisa de uma conta de etapa 1.
- **US4** (matriz) depende da fase 2. Pode correr em paralelo com US1 e US2.
- **US3** (equipe) depende de US4, porque o `authz` decide o que cada papel vê.
- **US6** (tenant na borda) depende de US3 (`tid` da equipe) e da fixture de slug.
- **US7** (Gestão) depende de US4 e US3, porque reusa as credenciais de equipe.
- **US5** (suporte) depende de US7 (conta de Suporte) e de US4 (`allow_in_support_session`).
- **US8** (exclusão) depende de US1.
- **Polish** depois das histórias.

### Within Each User Story

- Testes primeiro (falhando) → domínio → HTTP → gateway → telas → alertas e runbooks.

### Parallel Opportunities

- Fase 1: T002–T006.
- Fase 2: testes T007–T011; T017 e T020 junto com T012–T016.
- Depois da fase 2: US1 e US4 em paralelo; depois US2 e US8, em paralelo com US3.
- Telas de app e web marcadas com [P] em paralelo dentro de cada história.

---

## Parallel Example: User Story 3

```bash
# Testes primeiro, juntos:
Task: "T046 contrato em services/identity/src/http/staff.contract.test.ts"
Task: "T047 credenciais em services/identity/src/staff/credentials.int.test.ts"
Task: "T048 segundo fator em services/identity/src/staff/mfa.int.test.ts"
Task: "T049 equipe em services/identity/src/team/team.int.test.ts"
Task: "T050 E2E em apps/tenant-web/e2e/staff-auth.spec.ts"

# Depois do domínio e das rotas (T051–T055), as telas juntas:
Task: "T056 tenant-web auth e equipe"
Task: "T057 pro-mobile auth"
```

---

## Implementation Strategy

### MVP First (US1)

1. Fases 1 e 2.
2. US1: consumidor entra com OTP.
3. **Parar e validar** com o quickstart §1.

### Incremental Delivery

1. US1 → US2 (consumidor completo).
2. US4 → US3 → US6 (equipe com autorização declarativa e tenant na borda; a partir daqui o isolamento usa credenciais reais).
3. US7 → US5 (Gestão e impersonation).
4. US8 → Polish.

### Observação para um desenvolvedor

Ordem sugerida: Fase 1 → Fase 2 → US1 → US2 → US4 → US3 → US6 → US7 → US5 → US8 → Polish.

---

## Notes

- T091 foi acrescentada pelo `/speckit-analyze` da 009 (2026-11-26): pré-cadastro de consumidor pela equipe.
- [P] = arquivos diferentes, sem dependência pendente.
- Cada tarefa cita o REQ-IDN que atende. Campos com restrição citam `data-model.md` e o campo.
- Nenhum código, senha, token ou PII em claro, em log ou em evento.
- O SMS de OTP é custo variável do produto, aceito como exceção à regra de R$ 0 (decisão de 2026-11-26, research R3), com teto diário no back-office e alerta (T032). A escolha dos dois provedores fica para a implementação.
- T090 foi acrescentada pelo `/speckit-analyze` de 2026-11-26 (Polish); a numeração não foi refeita.
- Commit por tarefa ou grupo lógico, em branch `003-identidade-acesso`, por PR.
- T093 acrescentada na análise da 023 (2026-11-27): evento de primeiro acesso pelo app.
- T092 acrescentada na análise da 021 (2026-11-27): aplicação do bloqueio de consumidor.
- T094 a T102 acrescentadas em 2026-11-29 (correção pedida pelo `/speckit-analyze` da 005; branch `003-cadastro-conta-equipe`): REQ-IDN-082..084. Análise da correção: a O01 (`9:2`) só desenha nome e e-mail, então senha e confirmação ficam em `docs/design/telas-sem-prototipo-003.md`; o cadastro pede senha (a passkey entra depois, no segundo fator); a cópia do contrato de eventos em `contracts/` está atrás da de `packages/contracts`, que é a fonte; o `account_id` de `grantTenantOwner` vem do ator confirmado pelo gateway no onboarding da 005, nunca do corpo.
