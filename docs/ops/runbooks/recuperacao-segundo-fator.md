# Recuperação do segundo fator sem os códigos (spec 003; REQ-IDN-027)

Quem perdeu o aparelho do autenticador **e** os 10 códigos de recuperação não entra sozinho. A recuperação é feita
pelo **Suporte** (ou SRE) e fica no registro de ações privilegiadas.

## Confirmação de identidade (antes de qualquer ação)

1. A pessoa abre o chamado pelo e-mail cadastrado na conta (não aceite outro e-mail).
2. Equipe de estabelecimento: confirme com o **Proprietário** do tenant, por um canal já conhecido (telefone do
   cadastro), que a pessoa é da equipe. Se quem perdeu o fator é o próprio Proprietário, faça videochamada com
   documento com foto e confira com os dados do contrato.
3. Conta da Gestão: confirmação pelo SRE responsável, em chamada de vídeo.
4. Na dúvida, **não** recupere. Tomada de conta por engenharia social é o risco principal aqui.

## Ação

1. No back-office (Gestão), com o seu segundo fator confirmado há no máximo 5 minutos, chame
   `POST /v1/admin/staff/{account_id}/mfa-reset` com a justificativa (mínimo 20 caracteres, cite o número do chamado e
   como a identidade foi confirmada). Só Suporte e SRE têm a ação `staff.mfa.reset`; ninguém recupera a própria conta.
2. O efeito: TOTP, passkeys e códigos de recuperação são apagados, todas as sessões da conta caem e o evento
   `identity.staff.mfa_reset.v1` é publicado. A senha continua a mesma.
3. Na próxima entrada, a pessoa cadastra o segundo fator de novo e recebe 10 códigos novos. Oriente a guardá-los.

## Depois

- O registro fica em `identity_privileged_action_log` (ação `staff.mfa.reset`, quem fez, justificativa, IP).
- Se a pessoa suspeita de que a senha também vazou, oriente a trocá-la logo depois de entrar.
