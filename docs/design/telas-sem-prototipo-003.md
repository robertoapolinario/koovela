# Telas sem protótipo — spec 003 (correção de 2026-11-29)

| Tela | Rota | Base | O que falta no Figma |
|---|---|---|---|
| Criar conta de equipe | `painel.koovela.com/criar-conta` | O01 (`9:2`): campos "Seu nome" e "E-mail" | Campo de senha e a confirmação "confira seu e-mail" (REQ-IDN-082) |
| Confirmar e-mail do cadastro | `painel.koovela.com/confirmar-conta?token=…` | Cartão de entrada da W05 (`47:191`) | Estado "confirmando" e link vencido; o cadastro do segundo fator reaproveita o fluxo da 003 |

Montadas com os componentes da 001 (`AuthCard`, `Field`, `Button`) e os tokens; revisar no Figma quando o design voltar à O01.
