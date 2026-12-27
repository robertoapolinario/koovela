# Ligar pagamentos simulados e avaliações no dev (D63, spec 016)

**Quando**: uma vez, para homologar no dev as specs que dependem de pagamento e a 016. O provedor simulado só aceita
dados sintéticos e nunca vale em produção. O `cloud-init` só roda na criação do host, por isso o passo 4 é manual.

**A ordem importa**: o `app-host.yml` só pode pedir os segredos novos depois que eles existirem no host. Antes disso,
o deploy do dev falharia por falta dos arquivos. O deploy também não atualiza `/opt/koovela`: sem o `git pull` do
passo 4, a pilha continua com o `app-host.yml` antigo.

1. **Aplicar o OpenTofu** em `infra/tofu/envs/dev`. O plano deve mostrar só cinco segredos novos no Vault:
   `mysql_password_payments`, `payments_service_token`, `psp_webhook_secret`, `mysql_password_engagement` e
   `engagement_service_token`. Se mostrar troca de host, pare.
2. **Preencher os cinco segredos**, uma vez só (repetir troca os valores). O arquivo gerado tem nomes e OCIDs, sem valores:

   ```sh
   for s in mysql_password_payments payments_service_token psp_webhook_secret mysql_password_engagement engagement_service_token; do
     id=$(oci vault secret list -c "$TF_VAR_compartment_id" --name "$s" --query 'data[0].id' --raw-output)
     oci vault secret update-base64 --force --secret-id "$id" \
       --secret-content-content "$(openssl rand -base64 32 | tr -d '\n' | openssl base64 -A)" >/dev/null && echo "$s $id"
   done > /tmp/ocids-novos.txt
   ```

3. **Integrar o PR** que declara os cinco segredos no `infra/compose/app-host.yml` e fazer o passo 4 em seguida.
4. **Levar os OCIDs ao `dev-hml-01`** (o `sed` garante a quebra de linha no fim do arquivo) e, no host, rodar o bloco:

   ```sh
   ssh ssh-app-dev.koovela.com "sudo sed -i '\$a\\' /etc/koovela/secrets.ocids && sudo tee -a /etc/koovela/secrets.ocids >/dev/null" < /tmp/ocids-novos.txt
   ```

   ```sh
   sudo systemctl start koovela-secrets.service
   sudo ls /etc/koovela/secrets | grep -cE 'payments|psp_webhook|engagement'   # tem de dar 5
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
5. **Cadastrar as taxas da Koovela** no back-office (Pagamentos, taxas): uma pessoa de finanças ou SRE cria a versão e
   **outra** aprova. Sem isso o checkout responde `payments.fee_config_missing`.
6. **Conferir**: `/v1/health` verde e um agendamento sintético pago com cartão de teste. Final `0002` é recusado.

O recebedor fica em análise e o Pix fica pendente até chegar um webhook assinado com `psp_webhook_secret`. Sem esse
segredo, todo webhook é recusado.

**Desfazer**: voltar o `app.env.antes` para `/etc/koovela/app.env` e repetir o `koovela-deploy`.
