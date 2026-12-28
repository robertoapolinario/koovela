# Telas da spec 010: quadros e pendências de desenho

Protótipo: Figma `uHnkbY8CjhyvGU31WrpKN0`. Registro das telas da política de cancelamento e no-show (T042).

## Com quadro no Figma

| Tela | Código | Nó no Figma | Onde está no código |
| --- | --- | --- | --- |
| Política de cancelamento e no-show | `P19` | `14:2227` | `apps/tenant-web/app/routes/policy.tsx` |
| Contestações de multa (fila da filial) | `P37` | `136:7729` | `apps/tenant-web/app/routes/disputes.tsx` (PR #266) |
| Resumo e aceite da política (web) | `W10` | D1 | `apps/consumer-web/app/routes/book.tsx` |
| Resumo e aceite da política (app) | `C08` | M1 | `apps/consumer-mobile/app/[slug]/book.tsx` |

## Ainda sem quadro no Figma

| Tela | Base no protótipo | Situação no código |
| --- | --- | --- |
| Valor, prazo e lista por serviço do sinal | `P19` (`14:2227`) | O quadro mostra só "Quando exigir sinal". Os campos usam os componentes que a tela já tem (`apps/tenant-web/app/components/policy/DepositRule.tsx`) |
| Caixa `"informei a política"` no agendamento manual | `P05` (`11:610`, gaveta `11:766`) | Servidor já aceita `policy_informed`; tela parada até o quadro incluir a caixa (issue da 010) |
| Contestar multa pelo cliente (app e web) | `C13` / `W06` | Rota `POST /v1/consumer/appointments/{appointment_id}/disputes` existe; telas paradas sem quadro |
| Formas de multa permitidas na Gestão | Back-office | Rota `PUT /v1/ops/scheduling/fee-forms` com papel `sre` e auditoria (PR #268); tela parada sem quadro. Padrão continua `record_only` |
