# Telas da spec 003 sem frame no protótipo

Protótipo: Figma `uHnkbY8CjhyvGU31WrpKN0` (páginas 00–09 conferidas em 2026-11-28). As telas abaixo não têm frame
próprio. Foram montadas com os componentes da página **01 · Fundamentos** (Logo `2:220`, Campo `3:33`, Botão `3:19`,
Selo `3:57`) sobre o cartão da W05 (`47:191`) e o layout da C02 (`5:41`), e citam um código provisório. Precisam de
desenho antes da revisão final da interface.

| Tela | Código provisório | Onde está no código |
|---|---|---|
| Entrar da equipe (e-mail e senha) | `W05-staff-login` | `packages/ui-web/src/auth/StaffAuth.tsx`, `apps/tenant-web/app/routes/entrar.tsx`, `apps/pro-mobile/app/(auth)/entrar.tsx` |
| Segundo fator (TOTP, passkey) e cadastro | `W05-staff-mfa` | `StaffAuth.tsx` |
| Códigos de recuperação | `W05-staff-recovery` | `StaffAuth.tsx` |
| Aceite de convite | `W05-staff-invite` | `apps/tenant-web/app/routes/convite.tsx` |
| Entrar e ativação da Gestão | `G-admin-login`, `G-admin-activate` | `apps/admin-web/app/routes/{entrar,ativar}.tsx` |
| Contas da Gestão | `G-admin-accounts` | `apps/admin-web/app/routes/contas.tsx` |
| Faixa de sessão de suporte e lista do Proprietário | `P26-support` | `apps/tenant-web/app/components/SupportBanner.tsx`, `app/routes/support-sessions.tsx` |
| Aparelhos conectados e excluir conta (detalhe da C18) | `C18-devices`, `C18-delete` | `apps/consumer-mobile/app/perfil/{aparelhos,excluir}.tsx` |
| Criar conta de equipe (correção de 2026-11-29): nome e e-mail vêm da O01 (`9:2`); faltam a senha e o "confira seu e-mail" | `O01-account` | `apps/tenant-web/app/routes/criar-conta.tsx` |
| Confirmar e-mail do cadastro (estado "confirmando" e link vencido; o segundo fator reaproveita o fluxo acima) | `O01-account` | `apps/tenant-web/app/routes/confirmar-conta.tsx` |

Quando os frames existirem, troque o código provisório pelo do protótipo (`data-screen-code`) e ajuste os estilos.
