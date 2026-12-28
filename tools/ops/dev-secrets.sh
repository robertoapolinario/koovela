#!/bin/sh
# dev-secrets.sh — Provisionamento e sincronização idempotente dos 5 segredos de pagamentos simulados
# e avaliações no ambiente dev (Fase 3 / D63 / spec 016 / #74).
#
# Uso:
#   sh tools/ops/dev-secrets.sh [--dry-run]
#
# Segurança:
# - Só opera nos 5 segredos do Vault do dev via -target e trava jq explícita antes do apply.
# - Nunca lê nem imprime valores de segredos em stdout, stderr ou argumentos de processo.
# - Grava conteúdo no OCI Vault apenas via arquivo temporário 0600 (--from-json file://...),
#   removido imediatamente após o uso e no trap EXIT.
# - Idempotente: segredo com current-version-number > 1 nunca é alterado.
set -eu

export OCI_AUTH=SecurityToken
export OCI_CONFIG_FILE_PROFILE=KOOVELA_DEV
export OCI_CLI_AUTH=security_token
export OCI_CLI_PROFILE=KOOVELA_DEV

DRY_RUN=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) echo "argumento desconhecido: $1" >&2; exit 2 ;;
  esac
done

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
ROOT_DIR=$(cd "$SCRIPT_DIR/../.." && pwd)

TOFU=${TOFU:-tofu}
OCI=${OCI:-oci}
SSH=${SSH:-ssh}
JQ=${JQ:-jq}
OPENSSL=${OPENSSL:-openssl}
TOFU_DIR=${TOFU_DIR:-$ROOT_DIR/infra/tofu/envs/dev}
SSH_HOST=${SSH_HOST:-ssh-app-dev.koovela.com}
COMPARTMENT_ID=${TF_VAR_compartment_id:-}

SECRETS="mysql_password_payments payments_service_token psp_webhook_secret mysql_password_engagement engagement_service_token"

die() { echo "dev-secrets: $*" >&2; exit 1; }

[ -n "$COMPARTMENT_ID" ] || die "TF_VAR_compartment_id obrigatório (conta OCI do dev)"

TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/koovela-dev-secrets.XXXXXX")
chmod 0700 "$TMP_DIR"
trap 'rm -rf "$TMP_DIR"' EXIT INT TERM

PLAN_FILE="$TMP_DIR/dev-secrets.tfplan"
PLAN_JSON="$TMP_DIR/dev-secrets.plan.json"
OCIDS_FILE="$TMP_DIR/ocids.txt"
: > "$OCIDS_FILE"

# 1. Valida acesso à conta do dev.
echo "• validando acesso OCI do dev (perfil $OCI_CLI_PROFILE)"
$OCI iam compartment get --compartment-id "$COMPARTMENT_ID" --query 'data.id' --raw-output >/dev/null \
  || die "falha ao validar compartimento OCI do dev"

# 2. Plan restrito aos 5 segredos do Vault.
if [ -n "${TOFU_BACKEND_ENDPOINT:-}" ]; then
  BACKEND_ENDPOINT="$TOFU_BACKEND_ENDPOINT"
else
  NS=$($OCI os ns get --query 'data' --raw-output 2>/dev/null || echo "")
  [ -n "$NS" ] && [ "$NS" != "null" ] || die "falha ao obter namespace do Object Storage (oci os ns get)"
  BACKEND_ENDPOINT="https://${NS}.compat.objectstorage.sa-saopaulo-1.oraclecloud.com"
fi
echo "• executando tofu init e plan (somente os 5 segredos)"
$TOFU -chdir="$TOFU_DIR" init -input=false -backend-config="endpoints={s3=\"${BACKEND_ENDPOINT}\"}" >/dev/null || die "tofu init falhou"
(
  umask 077
  $TOFU -chdir="$TOFU_DIR" plan -input=false -out="$PLAN_FILE" \
    -target='module.vault.oci_vault_secret.this["mysql_password_payments"]' \
    -target='module.vault.oci_vault_secret.this["payments_service_token"]' \
    -target='module.vault.oci_vault_secret.this["psp_webhook_secret"]' \
    -target='module.vault.oci_vault_secret.this["mysql_password_engagement"]' \
    -target='module.vault.oci_vault_secret.this["engagement_service_token"]' \
    >/dev/null
) || die "tofu plan falhou"

$TOFU -chdir="$TOFU_DIR" show -json "$PLAN_FILE" > "$PLAN_JSON" || die "tofu show -json falhou"

# 3. Trava jq: só permite criar os 5 segredos; qualquer outra mudança é recusada.
GATE_JSON=$($JQ -c '
  (["mysql_password_payments","payments_service_token","psp_webhook_secret","mysql_password_engagement","engagement_service_token"]
   | map("module.vault.oci_vault_secret.this[\"" + . + "\"]")) as $permitidos
  | [.resource_changes[]? | select((.change.actions != ["no-op"]) and (.change.actions != ["read"]))] as $mudancas
  | [$mudancas[] | select((.address as $a | ($permitidos | index($a)) != null) and .change.actions == ["create"]) | {address, actions: .change.actions}] as $criar
  | [$mudancas[] | select((.address as $a | ($permitidos | index($a)) == null) or .change.actions != ["create"]) | {address, actions: .change.actions}] as $fora
  | {
      aprovado: (($fora | length) == 0 and ($criar | length) > 0),
      criar: ($criar | length),
      fora: $fora
    }
' "$PLAN_JSON") || die "falha ao avaliar trava jq do plano"

FORA_COUNT=$(printf '%s' "$GATE_JSON" | $JQ -r '.fora | length')
CRIAR_COUNT=$(printf '%s' "$GATE_JSON" | $JQ -r '.criar')
APROVADO=$(printf '%s' "$GATE_JSON" | $JQ -r '.aprovado')

echo "• trava do plano: aprovado=$APROVADO criar=$CRIAR_COUNT fora=$FORA_COUNT"

if [ "$FORA_COUNT" -ne 0 ]; then
  echo "✖ plano recusado — mudanças fora dos 5 segredos permitidos:" >&2
  printf '%s' "$GATE_JSON" | $JQ -r '.fora[] | "  - \(.address): \(.actions | join(","))"' >&2
  exit 1
fi

if [ "$APROVADO" = "true" ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    echo "[dry-run] aplicaria plano aprovado (criar: $CRIAR_COUNT)"
  else
    echo "• aplicando plano aprovado (criar: $CRIAR_COUNT)"
    $TOFU -chdir="$TOFU_DIR" apply -input=false "$PLAN_FILE" >/dev/null || die "tofu apply falhou"
  fi
else
  echo "• nenhum segredo novo a criar (criar: 0); seguindo para verificação"
fi

# 4. Preenche apenas segredos novos (current-version-number == 1), via arquivo temporário 0600.
for s in $SECRETS; do
  id=$($OCI vault secret list -c "$COMPARTMENT_ID" --name "$s" --query 'data[0].id' --raw-output 2>/dev/null || echo "")
  if [ -z "$id" ] || [ "$id" = "null" ]; then
    if [ "$DRY_RUN" -eq 1 ]; then
      echo "[dry-run] segredo $s ainda não existe no Vault (seria criado e preenchido)"
      continue
    fi
    die "segredo $s não encontrado no Vault após o plano/apply"
  fi

  ver=$($OCI vault secret get --secret-id "$id" --query 'data."current-version-number"' --raw-output) \
    || die "falha ao ler metadados de $s"

  case "$ver" in
    1)
      if [ "$DRY_RUN" -eq 1 ]; then
        echo "[dry-run] preencheria segredo $s (current-version-number=1)"
      else
        val_b64=$($OPENSSL rand -base64 32 | tr -d '\r\n' | $OPENSSL base64 -A)
        payload="$TMP_DIR/$s.payload.json"
        (
          umask 077
          $JQ -n --arg id "$id" --arg content "$val_b64" \
            '{secretId: $id, secretContentContent: $content}' > "$payload"
        )
        $OCI vault secret update-base64 --force --from-json "file://$payload" >/dev/null \
          || { rm -f "$payload"; unset val_b64; die "falha ao preencher segredo $s"; }
        rm -f "$payload"
        unset val_b64
        echo "• segredo $s preenchido (versão inicial)"
      fi
      ;;
    *[!0-9]*|"")
      die "versão inesperada em $s: $ver"
      ;;
    *)
      echo "• segredo $s já preenchido (current-version-number=$ver); mantido"
      ;;
  esac

  printf '%s %s\n' "$s" "$id" >> "$OCIDS_FILE"
done

# 5. Atualiza /etc/koovela/secrets.ocids no host (backup antes, sem deploy em andamento) e sincroniza.
if [ "$DRY_RUN" -eq 1 ]; then
  echo "[dry-run] atualizaria /etc/koovela/secrets.ocids em $SSH_HOST (com backup e checagem de deploy.lock) e rodaria koovela-secrets.service"
  echo "[dry-run] conferiria presença, tamanho > 0 e ausência de PREENCHER-PELO-RUNBOOK nos 5 arquivos"
  exit 0
fi

echo "• atualizando /etc/koovela/secrets.ocids em $SSH_HOST"
$SSH "$SSH_HOST" 'set -eu
  if [ -d /var/lib/koovela/deploy.lock ]; then
    echo "deploy em andamento; abortando atualização de secrets.ocids" >&2
    exit 1
  fi
  sudo cp /etc/koovela/secrets.ocids "/etc/koovela/secrets.ocids.bak.$(date -u +%Y%m%dT%H%M%SZ)"
  sudo sed -i "\$a\\" /etc/koovela/secrets.ocids
  while read -r name ocid; do
    [ -n "${name:-}" ] && [ -n "${ocid:-}" ] || continue
    if ! sudo grep -qE "^${name} " /etc/koovela/secrets.ocids; then
      printf "%s %s\n" "$name" "$ocid" | sudo tee -a /etc/koovela/secrets.ocids >/dev/null
    fi
  done
  sudo systemctl start koovela-secrets.service
' < "$OCIDS_FILE" || die "falha ao atualizar/sincronizar segredos em $SSH_HOST"

# 6. Confere os 5 arquivos no host sem mostrar nenhum valor.
echo "• conferindo os 5 arquivos em /etc/koovela/secrets (sem exibir valores)"
$SSH "$SSH_HOST" 'set -eu
  for s in mysql_password_payments payments_service_token psp_webhook_secret mysql_password_engagement engagement_service_token; do
    f="/etc/koovela/secrets/$s"
    sudo test -f "$f" || { echo "ausente: $f" >&2; exit 1; }
    sudo test -s "$f" || { echo "vazio: $f" >&2; exit 1; }
    if sudo grep -q "PREENCHER-PELO-RUNBOOK" "$f"; then
      echo "placeholder encontrado em: $f" >&2
      exit 1
    fi
  done
  echo "ok: 5 segredos presentes e preenchidos"
' || die "verificação final dos segredos falhou em $SSH_HOST"

echo "✔ segredos de pagamentos simulados e avaliações sincronizados no dev"
