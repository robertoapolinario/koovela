# Ligar pagamentos simulados e avaliações no dev (D63, spec 016)

**Quando**: uma vez, para homologar no dev as specs que dependem de pagamento e a 016. O provedor simulado só aceita
dados sintéticos e nunca vale em produção. O `cloud-init` só roda na criação do host, por isso o passo 4 é manual.

**A ordem importa**: o `app-host.yml` só pode pedir os segredos novos depois que eles existirem no host. Antes disso,
o deploy do dev falharia por falta dos arquivos. O deploy também não atualiza `/opt/koovela`: sem o `git pull` do
passo 4, a pilha continua com o `app-host.yml` antigo.

1. **Provisionar e sincronizar os cinco segredos no dev** (idempotente, com trava `jq` que só aceita criar os
   cinco segredos no Vault e nunca expõe valores). Primeiro simule com `--dry-run`, depois rode sem a flag:

   ```sh
   export TF_VAR_compartment_id="<ocid-do-compartimento-dev>"
   sh tools/ops/dev-secrets.sh --dry-run
   sh tools/ops/dev-secrets.sh
   ```

   O script valida a conta do dev, roda `tofu init` + `plan` com `-target` só nos 5 segredos
   (`mysql_password_payments`, `payments_service_token`, `psp_webhook_secret`, `mysql_password_engagement` e
   `engagement_service_token`), recusa qualquer mudança fora deles, preenche apenas os que ainda estiverem em
   `current-version-number = 1` (via arquivo temporário `0600`), acrescenta as linhas faltantes em
   `/etc/koovela/secrets.ocids` (com backup e checando `deploy.lock`), roda `koovela-secrets.service` e confere
   que os 5 arquivos existem sem mostrar valores.

2. **Integrar o PR** que declara os cinco segredos no `infra/compose/app-host.yml` e fazer o passo 3 em seguida.
3. **Atualizar os domínios no `dev-hml-01` e subir** (o `cloud-init` só roda na criação do host):

   ```sh
   sudo git -C /opt/koovela pull --ff-only
   sudo cp /etc/koovela/app.env /etc/koovela/app.env.antes
   D=platform,tenancy,identity,backoffice,catalog,workforce,scheduling,notification,payments,engagement
   sudo sed -i -E -e "s/^(CORE|WORKER)_DOMAINS=.*/\\1_DOMAINS=$D/" -e '$a\' /etc/koovela/app.env
   for d in $(echo $D | tr , ' '); do
     U=MYSQL_USER_$(echo $d | tr a-z A-Z)
     grep -q "^$U=" /etc/koovela/app.env || echo "$U=svc_$d" | sudo tee -a /etc/koovela/app.env
   done
   sudo koovela-deploy --env dev --kind deploy \
     --manifest "/var/lib/koovela/releases/$(sudo cat /var/lib/koovela/current).json"
   ```

   O deploy cria os usuários do banco e carrega os domínios. Se a saúde falhar, ele volta sozinho.
4. **Cadastrar as taxas da Koovela** no back-office (Pagamentos, taxas): uma pessoa de finanças ou SRE cria a versão e
   **outra** aprova. Sem isso o checkout responde `payments.fee_config_missing`.
5. **Conferir**: `/v1/health` verde e um agendamento sintético pago com cartão de teste. Final `0002` é recusado.

O recebedor fica em análise e o Pix fica pendente até chegar um webhook assinado com `psp_webhook_secret`. Sem esse
segredo, todo webhook é recusado.

**Desfazer**: voltar o `app.env.antes` para `/etc/koovela/app.env` e repetir o `koovela-deploy`.
