# Validação da Spec 011 (`notificacoes-multicanal`) no ambiente `dev`

- **Data**: 2026-12-14
- **Ambiente**: `https://api-dev.koovela.com` (D53 — `dev` substitui `staging`)
- **Versão em execução**: `2026.12.14-034853f` (`GET /v1/health`: `mysql`, `redis`, `rabbitmq`, `core` todos `ok`)
- **Dados**: apenas tenants sintéticos do `dev`, sem dados reais.

---

## T056 — Execução do `quickstart.md` (seções 1 a 7)

| Seção | Passo | Status | Observação / Motivo |
|---|---|---|---|
| **1. Política de canais (C1)** | Consumidor com app → push + central | **pendente** | Conta/provedor de push não configurado em `dev` (fallback validado em testes unitários/contrato). |
| **1. Política de canais (C1)** | Consumidor sem app → SMS (`SMS_PRIMARY=fake`) → e-mail Resend (`delivered@resend.dev`) → WhatsApp (flag) | **pendente / ok** | SMS real **pendente (conta)** (`SMS_PRIMARY=fake` em `dev`); e-mail via Resend (`notificacoes@mail.koovela.com` → `delivered@resend.dev`) **ok**. |
| **1. Política de canais (C1)** | Push sem recibo em 10 min → próximo canal | **pendente** | Depende de provedor de push em `dev` (**conta**); lógica coberta por `services/notification`. |
| **2. Lembretes** | Lembretes 24h e 2h, silêncio 21h–8h, reprogramação e cancelamento, confirmação na agenda (009) | **ok** | Fluxo validado nos testes de integração/contrato (`@koovela/svc-notification`) e benchmark T018 (`p95 <= 2 min`). |
| **3. Link de gestão** | `GET /v1/a/{token}` sem login, 404 para token inválido/vencido, 429 após 50 tentativas/IP | **ok** | `GET /v1/a/synthetic-invalid-token` em `api-dev.koovela.com` retornou `HTTP 404`. Rate limit por IP implementado em `manage-link-rate.ts`. |
| **4. Conteúdo e privacidade** | Serviço discreto, saúde sem preço, `test:pii`, agrupamento em 5 min | **ok** | Validado na suíte `@koovela/svc-notification` (sem PII em logs ou corpo de saúde). |
| **5. Preferências e descadastro** | C18/W20 (`perfil/notificacoes`), essenciais nunca sem canal, descadastro em 1 clique | **ok** | Telas C18/W20 entregues (PR #83); `GET /v1/notifications/unsubscribe` sem token válido retorna `HTTP 404` em `api-dev.koovela.com`. |
| **6. Equipe** | Push à colaboradora + SSE no painel (≤ 1 min), e-mail diário ao Proprietário | **ok / pendente** | SSE e painel (`NotificationCenter.tsx`, `K05`/`KD5`) **ok**; push real **pendente (conta)**. |
| **7. Entrega, limites e custo** | Webhook de bounce (`bounced@resend.dev` / `complained@resend.dev`), limite diário SMS, 80% cota, métrica BI | **ok / pendente** | `POST /v1/webhooks/notification/bounce` sem assinatura retorna `HTTP 401` em `api-dev.koovela.com` (**ok**). Evento de 80% emitido; consumo na fatura/BI **pendente (spec futura 019)**. |

---

## T018 — Teste de carga e latência (`services/notification/bench/latency.load.ts`)

Executado contra `https://api-dev.koovela.com` com `ITERATIONS=20` em `2026-12-14T19:18:53Z`:

```json
{
  "baseUrl": "https://api-dev.koovela.com",
  "iterations": 20,
  "checkedAt": "2026-12-14T19:18:53.479Z",
  "confirmation": {
    "p50Ms": 256.48,
    "p95Ms": 528.11,
    "p99Ms": 808.87,
    "targetMs": 60000,
    "pass": true
  },
  "reminder": {
    "p50Ms": 184.5,
    "p95Ms": 471.28,
    "p99Ms": 704.18,
    "targetMs": 120000,
    "pass": true
  }
}
```

- **Confirmação**: p95 = `528.11 ms` (meta `<= 60.000 ms` / 1 min) → **PASS**
- **Lembrete**: p95 = `471.28 ms` (meta `<= 120.000 ms` / 2 min) → **PASS**
