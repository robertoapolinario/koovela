# OtpSmsSpendAboveBudget / OtpSmsSpendNearBudget — gasto com SMS de OTP perto ou acima do teto

**Severidade**: crítico (acima) · aviso (80%) · **Fonte**: `infra/observability/alerts/identity.yml` · **Spec**: 003 (REQ-IDN-011, REQ-IDN-013)

## O que significa

Os SMS de OTP enviados nas últimas 24 h, vezes o custo unitário (`OTP_SMS_UNIT_COST_CENTS`), passaram do teto diário (`OTP_SMS_DAILY_BUDGET_CENTS`; o back-office da spec 021 assume o ajuste). O SMS é o único custo variável aceito (research R3): o teto existe para conter abuso.

## Primeiros 10 minutos

1. Veja se é abuso: painel do identity, `identity_otp_requests_total` por `result` (`rate_limited` e `turnstile_required` subindo indicam bombardeio barrado; `accepted` subindo sem novos cadastros indica bombardeio passando).
2. Logs do `core`/`workers` só têm metadados (provedor, ref, sucesso); nunca o número. Procure origem concentrada pelo IP truncado:
   `SELECT ip_trunc, COUNT(*) n FROM koovela_identity.identity_otp_challenge WHERE created_at > NOW() - INTERVAL 1 HOUR GROUP BY ip_trunc ORDER BY n DESC LIMIT 10;`
3. Faixa de número concentrada: os limites por prefixo (`otp:rl:prefix:*`) já barram 30/h por faixa; se a faixa varia, bloqueie a origem no Cloudflare (WAF) para `/v1/auth/otp/request`.

## Resolver e registrar

- Abuso: regra no Cloudflare; o Turnstile continua exigido a partir do 2º pedido da origem.
- Crescimento legítimo: ajuste o teto (configuração ou back-office) com registro da decisão.
- Registre o incidente em `docs/ops/` com o gasto estimado.
