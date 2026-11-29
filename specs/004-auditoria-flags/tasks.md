---
description: "Lista de tarefas da spec 004 — Auditoria e feature flags"
---

# Tasks: Auditoria e feature flags

**Input**: documentos de `specs/004-auditoria-flags/`, locais e fora do repositório público.

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md); specs 001, 002 e 003 concluídas.

**Tests**: incluídos. O Princípio VIII (portão G-VIII) exige que os testes venham primeiro. Em cada história, as tarefas de teste vêm antes e DEVEM falhar antes do código.

**Organization**: por história de usuário (US1–US6), na ordem de prioridade da spec: US1, US2 e US4 são P1; US3 e US5 são P2; US6 é P3.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: pode rodar em paralelo (arquivos diferentes, sem dependência de tarefa incompleta).
- **[Story]**: história de usuário (US1…US6).
- Caminhos relativos à raiz do repositório `koovela/`, na estrutura do plan.md.

---

## Phase 1: Setup

- [X] T001 Criar o domínio `services/backoffice/`: `package.json`, `tsconfig.json`, plugin Fastify em `KOOVELA_DOMAINS` e as pastas `src/{audit,flags,http}` e `migrations/`.
- [X] T002 [P] Criar os pacotes `packages/platform/audit/` e `packages/platform/flags/` e a ferramenta `tools/flags-check/` (`package.json`, `tsconfig.json`, `src/index.ts`).
- [X] T003 [P] Adicionar as dependências fixadas: `canonicalize`, `@openfeature/server-sdk`, `@openfeature/web-sdk`, cliente S3 (`@aws-sdk/client-s3`) e `react-native-mmkv` nos apps.
  - Nota: `react-native-mmkv` não entrou: os apps são Expo sem build nativo próprio (L4 da análise). O último valor das flags no app fica no `expo-secure-store`, que os apps já usam (T038).
- [X] T004 [P] Copiar os contratos para `packages/contracts/openapi/backoffice-audit-flags.openapi.yaml`, `packages/contracts/asyncapi/backoffice-events.asyncapi.yaml`, `packages/contracts/schemas/audit-record.schema.json` e `packages/contracts/flags/flags.schema.json` (fonte: `specs/004-auditoria-flags/contracts/`) e rodar `pnpm contracts:generate`.
  - Nota: em `packages/contracts` o contrato ganhou tags `client`/`internal`, respostas Problem Details, esquemas concretos e três operações que faltavam: `listAuditQueries`/`getAuditQuery` (aviso de consulta pronta na G10, M5), `grantDpoAccess` (REQ-AUD-023) e `listFlagVersions` (histórico da G09, REQ-FLG-009). A cópia da spec foi atualizada junto.
- [X] T005 [P] Adicionar ao esquema de `packages/platform/config/` as chaves `AUDIT_SEAL_BUCKET`, `AUDIT_SEAL_ENDPOINT`, `AUDIT_SEAL_KEY_ID` e `AUDIT_SEAL_SECRET` (`secret: true`), `FLAGS_POLL_MS` (padrão 30000) e `AUDIT_SYNC_QUERY_MAX_DAYS` (padrão 90), e atualizar `.env.example`.
  - Nota: entrou também `AUDIT_EXPORT_BUCKET` (bucket das exportações separado dos selos, T046).
- [X] T006 [P] Adicionar o MinIO local como substituto do R2 com object lock em `infra/compose/dev.yml`, e o `chrony` com alerta de deriva acima de 1 s em `infra/host/cloud-init/` e `infra/observability/alerts/clock.yml` (research R13).
  - Nota: o MinIO deixou de publicar imagem pública (Docker Hub e quay.io recusam). No lugar, o **versitygw** v1.11.0 (gateway S3 com object lock), validado: retenção COMPLIANCE de 5 anos e remoção recusada. Serviço `audit-s3` em `infra/compose/dev.yml`; o chrony entra pelo cloud-init em `infra/host/cloud-init/{app,db}.yaml`.

---

## Phase 2: Foundational (pré-requisitos bloqueantes)

**Purpose**: tabelas `backoffice_*`, a biblioteca de gravação no outbox e a extensão da matriz.

**⚠️ CRITICAL**: nenhuma história começa antes desta fase.

### Testes da fundação (escrever primeiro; devem falhar)

- [X] T007 [P] Teste da biblioteca em `packages/platform/audit/src/record.test.ts`:
  - `audit.record(tx, …)` grava no `<domínio>_audit_outbox` da mesma transação;
  - o payload é validado pelo `audit-record.schema.json`;
  - `audit_id` é UUIDv5, com namespace por domínio e ação, da chave de idempotência quando houver (`data-model.md` `<domínio>_audit_outbox.audit_id`);
  - o relay do próprio domínio publica o registro no `audit.records` e marca `published_at` (`data-model.md` `<domínio>_audit_outbox.published_at`);
  - campos pessoais (nome, e-mail, celular) são recusados (REQ-AUD-014).

### Implementação da fundação

- [X] T008 Criar a migração `services/backoffice/migrations/0001_audit_flags.ts` em `koovela_platform` com:
  - `backoffice_audit_log`: particionada por mês; PK `seq`; UNIQUE `audit_id`; índices `(tenant_id, occurred_at)`, `(actor_id, occurred_at)`, `(action, occurred_at)`, `correlation_id` e `support_session_id`; CHECK em `data-model.md` `backoffice_audit_log.category` e `backoffice_audit_log.result`; `backoffice_audit_log.justification` `VARCHAR(500)`; `backoffice_audit_log.ip` `VARBINARY(16)` completo; `backoffice_audit_log.actor_id` e `backoffice_audit_log.actor_profile` só identificador e perfil;
  - `backoffice_audit_seal`, `backoffice_audit_subject`, `backoffice_audit_query`, `backoffice_feature_flag` e `backoffice_feature_flag_version`.
  - Nota: partição por faixa de `seq` (5 milhões por partição), e não por mês, porque o MySQL exige a coluna de partição em toda chave única; a deduplicação por `audit_id` fica no inbox do consumidor, na mesma transação. Entraram também `backoffice_audit_head` (cabeça da cadeia, único escritor), `backoffice_dpo_grant` (REQ-AUD-023), `backoffice_crypto_key` (cifra dos nomes de exibição) e a coluna `client` da flag (exposta em `/v1/flags`).
- [X] T009 Configurar os grants em `infra/migrations/src/grants.ts`: `svc_backoffice_audit` só com `INSERT`/`SELECT` em `backoffice_audit_log` e nenhum acesso a tabela de outro domínio; cada `*_audit_outbox` só com o usuário do próprio domínio (`INSERT, SELECT, UPDATE(published_at)`); nenhum usuário de aplicação com `UPDATE`/`DELETE` na trilha (REQ-AUD-010; Princípio VII).
  - Nota: um único usuário do domínio, `svc_backoffice`, com grants por prefixo do executor da 002; `backoffice_audit_log` está em `appendOnly` (só INSERT/SELECT). Não foi preciso um `svc_backoffice_audit` separado nem grant em tabela de outro domínio.
- [X] T010 Implementar `packages/platform/audit/src/record.ts`, com `audit.record(tx, entry)`; o gerador de migração do outbox por domínio em `packages/platform/audit/src/outbox-migration.ts`; e o relay do `<domínio>_audit_outbox` para o exchange `audit.records` sobre o `packages/platform/outbox` da 001 (`data-model.md` §1; `<domínio>_audit_outbox.audit_id` = UUIDv5 com namespace por domínio e ação da chave de idempotência quando houver, senão UUIDv7; `<domínio>_audit_outbox.published_at`).
  - Nota: o "outbox de auditoria" é o `<domínio>_outbox` da 001 com exchange `audit.records` (ver data-model §1): sem tabela nem relay novos. `audit.recordDenied` não existe: as negativas decididas no gateway vão pela rota interna do `backoffice` (T018).
- [X] T011 Estender `packages/contracts/rbac/permissions.schema.json` e `packages/contracts/rbac/permissions.yaml` com `audit_category` (`management` | `financial` | `support` | `tenant_admin`) e `justification_required` por ação, **substituindo** a marca `audit: true` da 003 (o gerador falha se sobrar `audit: true`) (a categoria `audit_access` de `backoffice_audit_log.category` não vai na matriz: é gerada só pelas consultas e exportações, REQ-AUD-024), mais as ações `audit.dpo_temporary_access` (concessão por prazo fixo feita pelo SRE, REQ-AUD-023), `feature_flag.read` e `internal.backoffice.audit_record`, todas as ações do contrato da 004 (`audit.search`, `audit.export`, `audit.seals.read`, `tenant_audit.search`, `public.flags.evaluate`) e `feature_flag.change` (já criada na 003) com `audit_category: management` e `justification_required`, e atualizar o gerador de `packages/platform/authz` (research R6).
  - Nota: `audit: true` saiu da matriz (o schema recusa). Pelo REQ-AUD-001, ganharam categoria também `catalog.service.manage`, `loyalty.configure` (tenant_admin), `nfse.issue` e `discount.grant` (financial), das specs seguintes.
- [X] T012 [P] Implementar o JSON canônico (RFC 8785) e o encadeamento `hash = SHA-256(prev_hash ‖ JCS(registro))` em `packages/platform/audit/src/chain.ts` (`data-model.md` `backoffice_audit_log.prev_hash`, `backoffice_audit_log.hash`).

**Checkpoint**: tabelas e biblioteca prontas; matriz com categoria de auditoria.

---

## Phase 3: User Story 1 - Toda ação obrigatória vira registro, sem exceção (Priority: P1) 🎯 MVP

**Goal**: 100% das ações obrigatórias geram exatamente um registro, atômico com a ação. Tentativas negadas também viram registro, e repetições não duplicam. Os registros provisórios de 002 e 003 são migrados para a trilha.

**Independent Test**: executar cada ação obrigatória e conferir um registro por ação; com falha forçada no outbox, a ação não acontece (quickstart §1).

### Tests for User Story 1 ⚠️

- [X] T013 [P] [US1] Gerador de testes de cobertura em `packages/platform/audit/src/coverage-generator.ts`, com saída em `services/*/src/__generated__/audit-coverage.int.test.ts`. Gera um teste por ação com `audit_category`: exatamente um registro, mais o registro da tentativa negada (REQ-AUD-001/005/006, SC-001); ações em lote geram um registro por alvo com o mesmo `correlation_id` (edge case "ação em lote", testado com a suspensão de 20 tenants); ignora `audit_access`, que não é ação da matriz.
  - Nota: `pnpm audit:generate` gera `services/{identity,tenancy,backoffice}/src/__generated__/audit-coverage.int.test.ts` (17 ações auditadas com rota) e o `contracts:check` falha se estiver desatualizado. Cada domínio escreve `src/audit-coverage.scenarios.ts`. As negadas são cobertas no teste do plugin `authz` do gateway (toda rota auditada registra a negada).
- [X] T014 [P] [US1] Teste de atomicidade em `packages/platform/audit/src/atomicity.int.test.ts`: falha injetada no outbox desfaz a ação (REQ-AUD-003).
- [X] T015 [P] [US1] Teste de idempotência e deduplicação em `services/backoffice/src/audit/ingest.int.test.ts`: a mesma chave de idempotência gera um só `audit_id`, e o ingestor nunca duplica (REQ-AUD-004).
- [X] T016 [P] [US1] Teste de latência em `packages/platform/audit/src/latency.int.test.ts`: a gravação acrescenta ≤ 50 ms p95 à ação (REQ-AUD-028).
  - Nota: p95 local bem abaixo de 50 ms (um `INSERT` no outbox).

### Implementation for User Story 1

- [X] T017 [US1] Implementar o ingestor único no `workers` em `services/backoffice/src/audit/ingest.ts`:
  - consome a fila `backoffice.audit.ingest` (canal `audit.records`, com DLQ e retentativa da 001); nunca lê tabela de outro domínio (Princípio VII);
  - confere que o `tenant_id` do registro é o do envelope do relay (REQ-AUD-015);
  - deduplica por `audit_id`;
  - atribui `seq` contínuo e o encadeamento (T012);
  - grava `backoffice_audit_log.ingested_at`;
  - copia sem transformar os campos de `data-model.md` `backoffice_audit_log.actor_id`, `backoffice_audit_log.actor_profile`, `backoffice_audit_log.ip` e `backoffice_audit_log.details` (recusa `details` com conteúdo de negócio pelo `audit-record.schema.json`);
  - meta de atraso ≤ 30 s p95 (`data-model.md` `backoffice_audit_log.seq`, `backoffice_audit_log.ingested_at`).
- [X] T018 [US1] Criar a migração `<domínio>_audit_outbox` e ligar o relay em `services/tenancy/` e `services/identity/`. Trocar as gravações em `tenancy_ops_action_log` e `identity_privileged_action_log` por `audit.record(tx)` em `services/tenancy/src/ops-log.ts` e em `services/identity/src/support-sessions/`. No gateway (`services/gateway/src/plugins/authz.ts`), as tentativas negadas (REQ-AUD-005) e as requisições em sessão de suporte passam a ir para `POST /v1/internal/backoffice/audit/records` (rota em `services/backoffice/src/http/internal.ts`, que grava no `backoffice_audit_outbox`); falha → 503 sem repassar.
  - Nota: `tenancy_ops_action_log` deixou de ser gravado; a idempotência das ações da G03 passa a usar o `audit_id` (UUIDv5 de ator + chave) com `INSERT` sem `IGNORE`, e as chaves antigas continuam valendo pela tabela antiga até a T064. O gateway não chama mais `/v1/internal/identity/privileged-actions` (marcada `deprecated` no contrato).
- [X] T067 [US1] Auditar dentro da transação cada ação já existente com `audit_category` (lista gerada da matriz; equipe e papéis, contas da Gestão, segundo fator, sessões de suporte, operação de tenants e as demais da 002 e da 003): `audit.record(tx, …)` no handler de domínio em `services/identity/src/` e `services/tenancy/src/`, até o teste gerado da T013 passar para todas (REQ-AUD-001, SC-001; achado H2 do `/speckit-analyze` de 2026-11-29).
  - Nota: identity (12 ações) e tenancy (3) cobertos pelos testes gerados; o cenário de `ops.tenancy.action` suspende 20 tenants com o mesmo `correlation_id` (edge case de lote). As do `backoffice` entram com US3/US5.
- [X] T019 [US1] Implementar a migração dos provisórios sem cruzar fronteira (Princípio VII): o `tenancy` publica `exportActions` (já existe, formato `audit-record.v1`) e o `identity` implementa `exportPrivilegedActions` no mesmo formato, cada um pelo próprio relay no `audit.records`, em ordem de `occurred_at` e com `source_domain`; comando `pnpm koovela audit import-provisional` em `tools/koovela-cli/src/commands/audit.ts` dispara as duas exportações e confere as contagens. As tabelas antigas ficam só leitura até o `contract` de cada dono (REQ-AUD-007, SC-008).
  - Nota: rotas internas `POST /v1/internal/{tenancy,identity}/audit/export-provisional` (credencial de serviço do dono) e `pnpm koovela audit import-provisional`. O teste do `tenancy` publica duas vezes e confere que não duplica.
- [X] T020 [US1] Implementar a tabela `backoffice_audit_subject` para nomes e e-mails de exibição, cifrados e apagáveis pela 022 sem tocar na cadeia, em `services/backoffice/src/audit/subjects.ts` (`data-model.md` `backoffice_audit_subject.display_name`, `backoffice_audit_subject.email`, ambos cifrados pelo `packages/platform/crypto` da 003, e `backoffice_audit_subject.anonymized_at`).
  - Nota: o `backoffice` tem o próprio anel de chaves (`backoffice_crypto_key`). Quem preenche os nomes de exibição é tratado na US3 (busca no `identity` pela API interna e cache cifrado aqui).
- [X] T021 [US1] Adicionar ao `.github/workflows/pr.yml` o portão dos testes gerados de cobertura de auditoria (T013), e a métrica `audit_ingest_lag_seconds` com alerta acima de 120 s e o alerta de crescimento da DLQ `backoffice.audit.ingest.dlq` em `infra/observability/alerts/audit.yml`.
  - Nota: os testes gerados são `*.int.test.ts` e rodam no job de integração do PR; o `contracts:check` falha se o gerado estiver desatualizado. Alertas em `infra/observability/alerts/audit.yml` (atraso, DLQ crítica, cadeia quebrada, selo ausente), com runbooks e teste `promtool`.

**Checkpoint**: toda ação obrigatória auditada e migração feita.

---

## Phase 4: User Story 2 - A trilha não pode ser alterada sem que se perceba (Priority: P1)

**Goal**: trilha só de inclusão, encadeada, com verificação diária e selo fora do banco e fora da OCI, e alerta crítico quando a cadeia quebra.

**Independent Test**: alterar um registro como root e conferir que a verificação aponta exatamente aquele `seq` (quickstart §2).

### Tests for User Story 2 ⚠️

- [X] T022 [P] [US2] Teste de adulteração em `services/backoffice/src/audit/verify.int.test.ts`: alterar, remover e reordenar registros é detectado, apontando o primeiro `seq` inconsistente (REQ-AUD-011, SC-002).
  - Nota: cobre alteração, remoção, troca de conteúdo entre dois registros e remoção do último registro do dia (detectada pela emenda com o dia seguinte).
- [X] T023 [P] [US2] Teste de permissões em `services/backoffice/src/audit/grants.int.test.ts`: `UPDATE` e `DELETE` como `svc_backoffice_audit` e como qualquer `svc_*` são recusados (REQ-AUD-010).
- [X] T024 [P] [US2] Teste do selo em `services/backoffice/src/audit/seal.int.test.ts`: selo gravado no bucket com object lock (MinIO); falha → nova tentativa por hora e alerta depois de 24 h (`data-model.md` `backoffice_audit_seal.status`, `backoffice_audit_seal.attempts`).
  - Nota: com o versitygw (região `auto`, como o R2) e object lock COMPLIANCE: a remoção do selo é recusada (`AccessDenied`).

### Implementation for User Story 2

- [X] T025 [US2] Implementar a verificação diária em `services/backoffice/src/audit/verify.ts`: recalcula a cadeia do dia e a raiz de Merkle e grava `backoffice_audit_seal` (`data-model.md` `backoffice_audit_seal.merkle_root`, `backoffice_audit_seal.last_hash`, `backoffice_audit_seal.status`, `backoffice_audit_seal.attempts`).
  - Nota: o dia é o do `ingested_at` (UTC), emendado no último registro anterior; o selo só sai do banco quando a cadeia confere. Tarefa `audit-seal` no `workers`, a cada hora.
- [X] T026 [US2] Implementar a escrita do selo no Cloudflare R2 com bucket lock de 5 anos em `services/backoffice/src/audit/seal-writer.ts` (`data-model.md` `backoffice_audit_seal.external_uri`, `backoffice_audit_seal.status`, `backoffice_audit_seal.attempts`; REQ-AUD-012). Antes, confirmar que o plano gratuito do R2 oferece bucket lock e registrar em `docs/ops/decisions/r2-bucket-lock.md`; se não houver, gravar o selo também como asset de release de um repositório público dedicado (sem custo). O uso do R2 por selos e exportações entra na métrica de cota da 001 (T086 da 001).
  - Nota: decisão em `docs/ops/decisions/r2-bucket-lock.md`. O R2 tem bucket locks; a documentação não cita restrição de plano, mas **falta confirmar que está no plano gratuito** ao aplicar em staging (alternativa sem custo registrada).
- [X] T027 [US2] Implementar `pnpm koovela audit verify --date` em `tools/koovela-cli/src/commands/audit.ts` e o alerta crítico `audit_chain_broken` em `infra/observability/alerts/audit.yml`.
  - Nota: a CLI chama `POST /v1/internal/backoffice/audit/seals/{date}/verify` (nova operação interna, ação `internal.backoffice.audit_verify`).
- [X] T028 [US2] Incluir `backoffice_audit_*` no backup e na cópia fora da OCI da 001 em `infra/host/backup/` (REQ-AUD-013) e criar o bucket R2 com object lock em `infra/tofu/modules/cloudflare-r2-audit/`.
  - Nota: o backup diário da 001 (`util.dumpInstance`) já copia todos os schemas, `koovela_platform` inclusive, para a OCI e o R2; o manifesto confere as tabelas `koovela_%`. Os buckets ficam em `infra/tofu/modules/cloudflare-r2-audit` (validado com `tofu validate`), ligados a staging e produção.

**Checkpoint**: adulteração detectável e selo diário fora da OCI.

---

## Phase 5: User Story 4 - Ligar e desligar funções por tenant sem deploy (Priority: P1)

**Goal**: cadastro de flags no repositório, regras no back-office, avaliação determinística por tenant com precedência fixa, propagação em até 60 s e falha segura.

**Independent Test**: ligar uma flag de exemplo para um tenant sintético e vê-la só para ele, na web e no app, em até 60 s; desligar e ver sumir (quickstart §4).

### Tests for User Story 4 ⚠️

- [X] T029 [P] [US4] Teste de propriedade em `packages/platform/flags/src/evaluate.property.test.ts`: a precedência de `data-model.md` §3 vale para qualquer combinação; o bucket `SHA-256(flag_key ‖ salt ‖ tenant_id) mod 10000` é estável enquanto o `salt` não muda (`data-model.md` `backoffice_feature_flag_version.config`; REQ-FLG-002/003).
- [X] T030 [P] [US4] Teste do contexto em `services/gateway/src/plugins/flags.test.ts`: `GET /v1/flags` avalia pelo tenant da credencial ou do slug; sem tenant, usa a regra global; `tenant_id` enviado pelo cliente é ignorado; `ETag` funciona (REQ-FLG-004).
- [X] T031 [P] [US4] Teste de propagação em `packages/platform/flags/src/propagation.int.test.ts`: uma mudança chega aos serviços (evento e polling de 30 s) e aos clientes (polling de 60 s) em ≤ 60 s (REQ-FLG-005, SC-004/005).
  - Nota: com Redis real e intervalos curtos; os padrões de produção somam no máximo 60 s (borda lendo o Redis a cada 5 s + clientes a cada 50 s), conferido no próprio teste.
- [X] T032 [P] [US4] Teste de falha em `packages/platform/flags/src/fallback.test.ts`: sem Redis e sem `core`, vale o último valor conhecido; sem ele, o `safe_value` (REQ-FLG-006).

### Implementation for User Story 4

- [X] T033 [US4] Criar `packages/contracts/flags/flags.yaml` com a flag de exemplo `platform.example_banner` (`release`) e o interruptor `payments.checkout_kill` (`kill_switch`), validado pelo `flags.schema.json`, e o gerador de tipos (`flags.isEnabled` só aceita chaves existentes) em `packages/platform/flags/src/generated/`.
  - Nota: `pnpm flags:generate` gera `packages/platform/flags/src/generated/definitions.ts` e o `contracts:check` falha se estiver desatualizado. A definição ganhou `client` (exposta em `/v1/flags`).
- [X] T034 [US4] Implementar a avaliação (precedência e bucket) e o provedor OpenFeature de servidor, com snapshot em memória, assinatura de `backoffice.feature_flag.changed.v1` e polling de `flags:snapshot:<env>`, em `packages/platform/flags/src/{evaluate,server-provider}.ts` (`data-model.md` `backoffice_feature_flag_version.config`).
  - Nota: os serviços atualizam o snapshot por polling (`FLAGS_POLL_MS`, 30 s); a assinatura do evento `changed` fica para quando um domínio consumir flags no servidor (hoje só a borda avalia, a cada 5 s).
- [X] T035 [US4] Implementar a sincronização da definição no deploy em `services/backoffice/src/flags/sync.ts`: chave nova entra desligada; chave removida do código vira `removed` (`data-model.md` `backoffice_feature_flag.state`).
  - Nota: chave nova de `release` entra desligada; `kill_switch` e `ops` entram no `safe_value` (desligar um interruptor novo pararia a funcionalidade). Roda a cada início do `core`.
- [X] T036 [US4] Implementar `GET /v1/flags` no gateway em `services/gateway/src/plugins/flags.ts`, com flags já avaliadas para o contexto e `ETag`.
- [X] T037 [P] [US4] Implementar o provedor de cliente web (polling de 60 s e ao voltar ao foco; último valor no `localStorage`) em `packages/platform/flags/src/web-provider.ts` e ligá-lo em `apps/{consumer-web,tenant-web,admin-web}`.
  - Nota: os clientes recebem flags já avaliadas na borda, então usam um provedor próprio leve (`@koovela/platform-flags/client` e `/react`), sem o `@openfeature/web-sdk`; o OpenFeature fica no servidor. Ligado no `SdkProvider` do `ui-web` (todas as superfícies web); a web do consumidor manda o slug da página.
- [X] T038 [P] [US4] Implementar o provedor de cliente React Native (polling de 60 s e ao voltar ao primeiro plano; MMKV; atualização antes da primeira escrita ao reconectar) em `packages/platform/flags/src/rn-provider.ts` e ligá-lo em `apps/{consumer-mobile,pro-mobile}`.
  - Nota: último valor no `expo-secure-store` (sem MMKV; L4), ligado no `SdkProvider` do `ui-native` (consumer-mobile e pro-mobile); `beforeWrite()` atualiza antes da primeira escrita ao reconectar.
- [X] T039 [US4] Implementar a faixa de exemplo atrás de `platform.example_banner` em todas as superfícies (SC-004): `packages/ui-web/src/components/ExampleBanner.tsx` ligado em `apps/{consumer-web,tenant-web,admin-web}/app/root.tsx` e `packages/ui-native/src/ExampleBanner.tsx` ligado em `apps/{consumer-mobile,pro-mobile}/app/_layout.tsx`, e o helper `withFlag(key, [true, false])` em `packages/testing/src/with-flag.ts` (REQ-FLG-013).
  - Nota: a faixa fica nos `SdkProvider` do `ui-web` e do `ui-native`, então aparece em todas as superfícies (M6). `withFlag` em `packages/testing/src/with-flag.ts`, usado no teste do app do consumidor.
- [X] T040 [US4] Implementar `pnpm koovela flags simulate <key> --tenants N` em `tools/koovela-cli/src/commands/flags.ts`.

**Checkpoint**: flag ligada para um tenant aparece só para ele em ≤ 60 s.

---

## Phase 6: User Story 3 - Pesquisar a trilha no back-office (Priority: P2)

**Goal**: pesquisa e exportação na tela G10 com recorte por perfil, a consulta auditada e a visão do Proprietário com a trilha do próprio tenant.

**Independent Test**: pesquisar com cada perfil e conferir o recorte e o tempo-alvo (quickstart §3).

### Tests for User Story 3 ⚠️

- [X] T041 [P] [US3] Teste de contrato de `searchAudit`, `exportAudit`, `listSeals` e `searchTenantAudit` em `services/backoffice/src/http/audit.contract.test.ts`.
  - Nota: cobre também `listAuditQueries`, `getAuditQuery`, `downloadAuditExport` e `grantDpoAccess` (operações acrescentadas na T004/T046).
- [X] T042 [P] [US3] Teste de recorte em `services/backoffice/src/audit/search-scope.int.test.ts`: SRE vê tudo; Fin/Ops só as categorias financeiras; Suporte só os próprios registros e os das sessões em que esteve; IP truncado fora do SRE; tenant só vê o próprio tenant; cada consulta e exportação gera registro `audit_access` (REQ-AUD-015/023/024/026); o DPO só consulta com concessão `audit.dpo_temporary_access` vigente, que expira no prazo e fica registrada na trilha (REQ-AUD-023).
  - Nota: o perfil de quem consulta vem do gateway em `x-koovela-roles` (só com a credencial do gateway, como o ator): o `backoffice` não lê tabela do `identity`.
- [X] T043 [P] [US3] Teste de desempenho em `services/backoffice/src/audit/search.perf.int.test.ts`: 90 dias em ≤ 5 s p95, com 10 milhões de registros sintéticos (REQ-AUD-022, SC-003).
  - Nota (2026-11-29): a primeira rodada deu p95 de 6,9 s porque a pesquisa ordenava só por `seq` e varria a chave primária para trás. A ordem passou a ser (`occurred_at`, `seq`) com cursor opaco `<ms>.<seq>`, e cada filtro usa o índice que termina em `occurred_at`: p95 de 74 ms (20 pesquisas de 13 a 74 ms). Gerar os 10 milhões leva cerca de 1h40 numa máquina local; por isso roda só com `AUDIT_PERF=1`.
- [X] T044 [P] [US3] Teste E2E em `apps/admin-web/e2e/audit.spec.ts` e `apps/tenant-web/e2e/tenant-audit.spec.ts`, com filtros, paginação, exportação e axe.

### Implementation for User Story 3

- [X] T045 [US3] Implementar a pesquisa em `services/backoffice/src/audit/search.ts`: filtros de REQ-AUD-021, paginação por `seq`, síncrona até 90 dias e assíncrona acima disso, com job no `workers` e o aviso de pronto na própria G10 (`data-model.md` `backoffice_audit_query.kind`, `backoffice_audit_query.status`; REQ-AUD-022); a resposta trunca `backoffice_audit_log.ip` para quem não é SRE (REQ-AUD-026).
  - Nota: a consulta assíncrona conta os registros no `workers` (tarefa `audit-queries`, 15 s) e depois é paginada sob demanda; o aviso de pronta fica na lista de consultas da G10.
- [X] T046 [US3] Implementar a exportação em `services/backoffice/src/audit/export.ts`: CSV mais JSON de prova (hashes e selos do intervalo), link assinado do R2 que expira em 24 h e justificativa obrigatória (`data-model.md` `backoffice_audit_query.justification`, `backoffice_audit_query.expires_at`; REQ-AUD-025). O arquivo é cifrado antes do envio (chave por exportação, guardada só no banco), vai para um bucket de exportações separado do bucket de selos, com regra de ciclo de vida que apaga o objeto em 24 h, e `backoffice_audit_query.result_uri` é limpo na expiração (CONST IV).
  - Nota: o download passa pelo `backoffice`, que decifra (nova operação `downloadAuditExport`); a chave fica cifrada em `backoffice_audit_query.result_key`.
- [X] T047 [US3] Implementar as rotas `/v1/admin/audit/*` e `/v1/tenant/audit/records` em `services/backoffice/src/http/audit.ts`, com o tenant sempre da credencial (REQ-AUD-027).
  - Nota: o gateway passou a repassar `/v1/admin/audit` e `/v1/admin/flags` ao `core`.
- [X] T048 [P] [US3] Implementar a tela G10 (Trilha de auditoria) em `apps/admin-web/app/routes/audit.tsx`, com "atualizado até HH:MM:SS" e a lista das consultas assíncronas da pessoa.
  - Nota: `apps/admin-web/app/routes/audit.tsx` (G10, Figma 18:1472). Os chips do protótipo foram mapeados para as categorias da trilha; "Concessões" fica com a 021.
- [X] T049 [P] [US3] Implementar a trilha do próprio tenant em `apps/tenant-web/app/routes/settings-audit.tsx`, com filtros por pessoa, ação, filial e período, a partir de Configurações (P26). É tela nova, sem protótipo: registrar em `docs/design/telas-sem-prototipo-004.md` para desenho antes da revisão final da interface (CONST XI).
  - Nota: `apps/tenant-web/app/routes/settings-audit.tsx` (`/settings/audit`, código provisório `P26-audit`), com link a partir das sessões de suporte (P26). Registrada em `docs/design/telas-sem-prototipo-004.md`.
- [X] T066 [US3] Registrar os casos de isolamento do `backoffice` em `services/backoffice/src/isolation.cases.ts` (REQ-TEN-044): `GET /v1/tenant/audit/records` com credencial do tenant B não alcança registro do tenant A (404 por recurso, lista vazia por filtro); `GET /v1/flags` avalia só pelo tenant da credencial ou do slug; o ingestor recusa registro cujo `tenant_id` difere do envelope do relay (REQ-AUD-015, REQ-FLG-004).
  - Nota: a matriz roda direto nas rotas do `backoffice` com os cabeçalhos do gateway; o caminho completo pela borda já é coberto pela suíte do `identity`. O parâmetro `tenant_id` do cliente na trilha é recusado (400).

**Checkpoint**: pesquisa por perfil e visão do Proprietário.

---

## Phase 7: User Story 5 - Toda mudança de flag é controlada e reversível (Priority: P2)

**Goal**: só SRE muda flags. Em produção, a mudança exige justificativa, reautenticação recente e prévia dos tenants afetados. Há concorrência otimista, histórico, reversão em um passo e auditoria com valor anterior e novo.

**Independent Test**: mudar uma flag três vezes, conferir o histórico e reverter para a primeira versão num passo (quickstart §5).

### Tests for User Story 5 ⚠️

- [X] T050 [P] [US5] Teste de contrato de `listFlags`, `changeFlag`, `revertFlag` e `evaluateFlagsForClient` em `services/backoffice/src/http/flags.contract.test.ts`.
  - Nota: `evaluateFlagsForClient` é da borda e tem teste próprio (`services/gateway/src/plugins/flags.test.ts`); aqui entram `listFlags`, `listFlagVersions` (acrescentada), `changeFlag` e `revertFlag`.
- [X] T051 [P] [US5] Teste de integração em `services/backoffice/src/flags/change.int.test.ts`:
  - perfil diferente de SRE → 403 (REQ-FLG-007);
  - produção sem justificativa ou sem reautenticação recente → recusado;
  - `dry_run` devolve os tenants afetados (REQ-FLG-008);
  - `If-Match` antigo → 409 (`data-model.md` `backoffice_feature_flag.version`; REQ-FLG-010);
  - reversão cria uma versão com `reverted_from` (`data-model.md` `backoffice_feature_flag_version.reverted_from`; REQ-FLG-009);
  - registro na trilha com valor anterior e novo (SC-006).

### Implementation for User Story 5

- [X] T052 [US5] Implementar a mudança e a reversão em `services/backoffice/src/flags/change.ts` (`data-model.md` `backoffice_feature_flag.version` para a concorrência otimista, `backoffice_feature_flag_version.config` e `backoffice_feature_flag_version.reverted_from`): versões imutáveis, contagem de tenants afetados, `audit.record()` com `details` antes e depois, e evento `backoffice.feature_flag.changed.v1`. Acionar o interruptor gera uma anotação no Grafana.
  - Nota: a prévia de afetados usa uma projeção de tenants do próprio `backoffice` (`backoffice_tenant_projection`, migração 0002), alimentada pelos eventos `tenancy.tenant.*.v1`, sem ler tabela do `tenancy`; a vertical chega com a 005. A anotação no Grafana ao acionar o interruptor sai pela métrica `flags_kill_switch_triggered_total` (painel T061).
- [X] T053 [US5] Implementar as rotas `/v1/admin/flags*` em `services/backoffice/src/http/flags.ts`, com as ações `feature_flag.read` e `feature_flag.change` da matriz (a segunda com `sensitive: true` e `justification_required`).
- [X] T054 [P] [US5] Implementar a tela G09 (Feature flags) em `apps/admin-web/app/routes/flags.tsx`: lista com tipo, estado por ambiente, regras, tenants afetados, responsável, data de remoção e último uso; edição com prévia, justificativa e reautenticação; histórico e reverter (REQ-FLG-011).
  - Nota: `apps/admin-web/app/routes/flags.tsx`. O "Nova flag" do protótipo virou orientação: flags nascem no `flags.yaml` (research R9). O segundo fator recente é pedido pela borda (`sensitive`).
- [X] T055 [P] [US5] Teste E2E em `apps/admin-web/e2e/flags.spec.ts`: criar, alterar, reverter e acionar o interruptor, com axe.

**Checkpoint**: mudança de flag controlada, auditada e reversível.

---

## Phase 8: User Story 6 - Flags não viram dívida (Priority: P3)

**Goal**: verificação semanal de flags vencidas e sem uso, e CI que bloqueia o código de flag de liberação vencida e a divergência entre código e cadastro.

**Independent Test**: criar uma flag com data de remoção no passado e outra sem uso há 30 dias e conferir os avisos (quickstart §6).

### Tests for User Story 6 ⚠️

- [X] T056 [P] [US6] Teste do `flags-check` em `tools/flags-check/__tests__/check.test.ts`: chave usada no código e ausente do `flags.yaml` falha; chave do cadastro sem uso no código avisa; PR que toca código de flag `release` vencida há mais de 30 dias falha (REQ-FLG-014, SC-007); flag `release` sem teste com `withFlag(key, [true, false])` falha (REQ-FLG-013).
- [X] T057 [P] [US6] Teste da higiene em `services/backoffice/src/flags/hygiene.int.test.ts`: marca `expired` e `unused` e avisa o responsável (`data-model.md` `backoffice_feature_flag.state`, `backoffice_feature_flag.last_evaluated_at`).

### Implementation for User Story 6

- [X] T058 [US6] Implementar `tools/flags-check/src/check.ts` (busca de `flags.isEnabled('…')` no diff e no código, e de `withFlag` nos testes de cada flag `release`) e o script `pnpm flags:check`, como portão no `.github/workflows/pr.yml`.
  - Nota: lê também o `"flag"` do contrato de UI (abas). Portão no job de qualidade do PR (`pnpm flags:check --base origin/<base>`). Na primeira rodada achou a aba Início sem teste ligada e desligada; o teste foi escrito.
- [X] T059 [US6] Implementar a tarefa semanal de higiene no `workers` em `services/backoffice/src/flags/hygiene.ts`, com `data-model.md` `backoffice_feature_flag.last_evaluated_at` vindo da métrica `flags_evaluations_total` e `backoffice_feature_flag.state`, e o comando `pnpm koovela flags hygiene`.
  - Nota: o último uso vem do Redis (a borda grava no máximo uma vez por minuto por flag), não da métrica do Prometheus, que o `backoffice` não consulta. O aviso ao responsável sai pelo alerta `FlagsExpired` e pelos eventos `expired`/`unused`/`reactivated` até a 011 notificar direto. A CLI chama a nova rota interna `POST /v1/internal/backoffice/flags/hygiene`.

**Checkpoint**: flags com data de validade fiscalizada.

---

## Phase 9: Polish & Cross-Cutting Concerns

- [ ] T060 [P] **Bloqueada até a 022** (decisão do `/speckit-analyze` de 2026-11-29, H4): implementar a remoção em bloco de partições vencidas, preservando os selos e com registro, em `services/backoffice/src/audit/retention.ts` (REQ-AUD-020). Piso legal de 5 anos fixo no código; prazo acima do piso lido das regras da 022 (`getRetentionRules`, CONST `[C4]`). Runbook `docs/ops/runbooks/retencao-trilha.md`.
- [X] T061 [P] Painel Grafana "Auditoria e flags" em `infra/observability/grafana/dashboards/backoffice.json`: atraso do ingestor, selos, verificações, avaliações de flags e interruptores.
  - Nota: `infra/observability/grafana/dashboards/backoffice.json` (pasta que o Grafana provisiona), com anotação automática quando um interruptor é acionado.
- [X] T062 [P] Escrever os runbooks `docs/ops/runbooks/{cadeia-auditoria-quebrada,interruptor-de-emergencia}.md`.
- [X] T063 Registrar no plano de cada spec seguinte a regra "funcionalidade nova visível = flag `release` desligada por padrão" em `docs/dev/flags.md` (REQ-FLG-012/015).
- [ ] T064 Executar a fase `contract` que remove as tabelas provisórias depois de 100% migrado, cada uma pelo próprio dono (Princípio VII): `tenancy_ops_action_log` em `services/tenancy/migrations/` e `identity_privileged_action_log` em `services/identity/migrations/`.
  - Pendente (2026-11-29): a fase `contract` só pode entrar depois que `pnpm koovela audit import-provisional` for executado e conferido em staging e produção; uma migração `contract` no repositório rodaria no próximo deploy antes disso e apagaria os registros antigos.
- [ ] T065 Executar o [quickstart.md](./quickstart.md) inteiro em staging e registrar o resultado em `docs/ops/decisions/validacao-004.md`.
  - Pendente (2026-11-29): precisa de staging no ar.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (1)** → **Foundational (2)** → histórias.
- **US1** (registro) depende da fase 2.
- **US2** (integridade) depende de US1, que precisa do ingestor e da cadeia em uso.
- **US4** (flags) depende só da fase 2 e pode correr em paralelo com US1 e US2.
- **US3** (pesquisa) depende de US1 e US2.
- **US5** (mudança controlada) depende de US4 e de US1 (auditoria da mudança).
- **US6** (higiene) depende de US4.
- **US1**: T067 depende de T010, T011 e T013.
- **Polish**: T064 depende de T019; T060 depende da spec 022; as demais vêm depois das histórias.

### Within Each User Story

- Testes primeiro (falhando) → biblioteca e domínio → rotas → telas → CI e alertas.

### Parallel Opportunities

- Fase 1: T002–T006.
- Depois da fase 2: US1 e US4 em paralelo; depois de US1, US2. Depois de US4, US5 e US6 em paralelo.
- Provedores web e RN (T037, T038) e as telas (T048, T049, T054) em paralelo.

---

## Parallel Example: User Story 4

```bash
# Testes primeiro, juntos:
Task: "T029 precedência e bucket em packages/platform/flags/src/evaluate.property.test.ts"
Task: "T030 contexto em services/gateway/src/plugins/flags.test.ts"
Task: "T031 propagação em packages/platform/flags/src/propagation.int.test.ts"
Task: "T032 falha em packages/platform/flags/src/fallback.test.ts"

# Provedores de cliente juntos:
Task: "T037 web-provider"
Task: "T038 rn-provider"
```

---

## Implementation Strategy

### MVP First (US1)

1. Fases 1 e 2.
2. US1: toda ação obrigatória auditada; provisórios migrados.
3. **Parar e validar** com o quickstart §1.

### Incremental Delivery

1. US1 → US2 (trilha confiável).
2. US4 (flags por tenant; a partir daqui toda função nova entra atrás de flag).
3. US3 e US5 (telas G10 e G09).
4. US6 → Polish.

### Observação para um desenvolvedor

Ordem sugerida: Fase 1 → Fase 2 → US1 → US2 → US4 → US3 → US5 → US6 → Polish.

---

## Notes

- T066 foi acrescentada pelo `/speckit-analyze` de 2026-11-26 (US3); a numeração não foi refeita.
- `/speckit-analyze` de 2026-11-29 (decisões aprovadas): a trilha chega ao `backoffice` por relay de outbox e fila `audit.records`, e as decisões do gateway pela rota interna `POST /v1/internal/backoffice/audit/records`, sem o `backoffice` ler tabela de outro domínio (C1/C2/H3; T009, T010, T017, T018, T019, T064); retenção com piso legal de 5 anos e prazo acima dele pela 022, T060 bloqueada (H4); ações `feature_flag.*` (H1); T067 nova (H2); citações de campos (H5); caminhos reais do repositório (M1); `audit_category` no lugar de `audit: true` (M4); aviso de consulta assíncrona na G10 (M5); faixa de exemplo em todas as superfícies (M6).
- O ingestor (T017) deve ser medido com 1.000 tenants no teste de carga de staging da 002 (T086 da 002).
- [P] = arquivos diferentes, sem dependência pendente.
- Cada tarefa cita o REQ-AUD ou REQ-FLG que atende. Campos com restrição citam `data-model.md` e o campo.
- A trilha nunca guarda nome, e-mail, celular ou conteúdo de negócio.
- Flags são operacionais. Funções por plano são da 019, e concessões da 021 (REQ-FLG-015).
- Commit por tarefa ou grupo lógico, em branch `004-auditoria-flags`, por PR.
