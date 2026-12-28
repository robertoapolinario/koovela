#!/usr/bin/env bats
# Testes do tools/ops/dev-secrets.sh com stubs de tofu, oci e ssh.
# Rodar: sh tools/ops/__tests__/run-bats.sh

setup() {
  export TEST_TMP="$BATS_TEST_TMPDIR/run"
  mkdir -p "$TEST_TMP"
  export TOFU_DIR="$TEST_TMP/tofu-dev"
  mkdir -p "$TOFU_DIR"

  export TF_VAR_compartment_id="ocid1.compartment.oc1..devtest"
  export TOFU="$TEST_TMP/tofu-stub"
  export OCI="$TEST_TMP/oci-stub"
  export SSH="$TEST_TMP/ssh-stub"
  export OPENSSL="$TEST_TMP/openssl-stub"
  export LOG_FILE="$TEST_TMP/calls.log"
  export PLAN_JSON_FIXTURE="$TEST_TMP/plan.json"
  export SECRET_MARKER="ULTRA_SECRET_MARKER_DO_NOT_LEAK_9f8e7d6c"

  SCRIPT="$BATS_TEST_DIRNAME/../dev-secrets.sh"

  cat > "$OPENSSL" <<STUB
#!/bin/sh
if [ "\$1" = "rand" ]; then
  echo "$SECRET_MARKER"
  exit 0
fi
exec openssl "\$@"
STUB
  chmod +x "$OPENSSL"

  cat > "$TOFU" <<STUB
#!/bin/sh
echo "tofu \$*" >> "$LOG_FILE"
case " \$* " in
  *" show -json "*)
    cat "$PLAN_JSON_FIXTURE"
    exit 0
    ;;
  *" plan "*)
    # Cria arquivo -out vazio para simular o plano salvo.
    for arg in "\$@"; do
      case "\$arg" in
        -out=*) out="\${arg#-out=}"; : > "\$out" ;;
      esac
    done
    exit 0
    ;;
esac
exit 0
STUB
  chmod +x "$TOFU"

  cat > "$OCI" <<STUB
#!/bin/sh
# Nunca loga conteúdo de arquivo --from-json, apenas os argumentos e metadados.
echo "oci \$*" >> "$LOG_FILE"
case "\$1 \$2 \$3" in
  "iam compartment get")
    echo "$TF_VAR_compartment_id"
    exit 0
    ;;
  "vault secret list")
    name=""
    prev=""
    for arg in "\$@"; do
      if [ "\$prev" = "--name" ]; then name="\$arg"; fi
      prev="\$arg"
    done
    echo "ocid1.vaultsecret.oc1..fake-\$name"
    exit 0
    ;;
  "vault secret get")
    sid=""
    prev=""
    for arg in "\$@"; do
      if [ "\$prev" = "--secret-id" ]; then sid="\$arg"; fi
      prev="\$arg"
    done
    case "\$sid" in
      *mysql_password_engagement*) echo "\${ENG_VER:-1}" ;;
      *) echo "\${DEFAULT_VER:-1}" ;;
    esac
    exit 0
    ;;
  "vault secret update-base64")
    # Garante que o segredo não foi passado como argumento.
    case " \$* " in
      *"$SECRET_MARKER"*) echo "LEAK_IN_ARGS" >&2; exit 99 ;;
    esac
    echo "update-base64-ok" >> "$LOG_FILE"
    exit 0
    ;;
esac
exit 0
STUB
  chmod +x "$OCI"

  cat > "$SSH" <<STUB
#!/bin/sh
echo "ssh \$*" >> "$LOG_FILE"
cat >> "$TEST_TMP/ssh.stdin"
exit 0
STUB
  chmod +x "$SSH"

  cat > "$PLAN_JSON_FIXTURE" <<'JSON'
{
  "resource_changes": [
    {"address": "module.vault.oci_vault_secret.this[\"mysql_password_payments\"]", "change": {"actions": ["create"]}},
    {"address": "module.vault.oci_vault_secret.this[\"payments_service_token\"]", "change": {"actions": ["create"]}},
    {"address": "module.vault.oci_vault_secret.this[\"psp_webhook_secret\"]", "change": {"actions": ["create"]}},
    {"address": "module.vault.oci_vault_secret.this[\"mysql_password_engagement\"]", "change": {"actions": ["create"]}},
    {"address": "module.vault.oci_vault_secret.this[\"engagement_service_token\"]", "change": {"actions": ["create"]}}
  ]
}
JSON
}

@test "recusa plano com troca, alteração ou destruição de servidor sem aplicar" {
  cat > "$PLAN_JSON_FIXTURE" <<'JSON'
{
  "resource_changes": [
    {"address": "module.vault.oci_vault_secret.this[\"mysql_password_payments\"]", "change": {"actions": ["create"]}},
    {"address": "module.hml_host.oci_core_instance.this", "change": {"actions": ["delete", "create"]}}
  ]
}
JSON
  run sh "$SCRIPT"
  [ "$status" -ne 0 ]
  [[ "$output" == *"module.hml_host.oci_core_instance.this"* ]]
  [[ "$output" == *"delete,create"* ]]
  ! grep -q "tofu .* apply " "$LOG_FILE"
  ! grep -q "update-base64" "$LOG_FILE"
  ! grep -q "^ssh " "$LOG_FILE"
}

@test "segredo já preenchido (current-version-number > 1) não é trocado e nenhum valor vaza" {
  export ENG_VER=3
  run sh "$SCRIPT"
  [ "$status" -eq 0 ]
  [[ "$output" == *"mysql_password_engagement já preenchido (current-version-number=3)"* ]]
  # 4 segredos com ver=1 atualizados; engagement (ver=3) mantido.
  [ "$(grep -c '^update-base64-ok$' "$LOG_FILE")" -eq 4 ]
  ! echo "$output" | grep -q "$SECRET_MARKER"
  ! grep -q "$SECRET_MARKER" "$LOG_FILE"
  ! grep -q "$SECRET_MARKER" "$TEST_TMP/ssh.stdin"
  # 5 linhas nome ocid enviadas ao host e 2 chamadas ssh (atualizar + verificar).
  [ "$(wc -l < "$TEST_TMP/ssh.stdin" | tr -d ' ')" -eq 5 ]
  [ "$(grep -c '^ssh ' "$LOG_FILE")" -eq 2 ]
}

@test "criar=0 pula tofu apply e segue direto para conferência/preenchimento" {
  cat > "$PLAN_JSON_FIXTURE" <<'JSON'
{"resource_changes": []}
JSON
  export DEFAULT_VER=2 ENG_VER=2
  run sh "$SCRIPT"
  [ "$status" -eq 0 ]
  ! grep -q "tofu .* apply " "$LOG_FILE"
  ! grep -q "update-base64" "$LOG_FILE"
  [[ "$output" == *"criar=0"* ]]
}

@test "modo --dry-run não executa tofu apply, update-base64 nem escrita no host" {
  run sh "$SCRIPT" --dry-run
  [ "$status" -eq 0 ]
  [[ "$output" == *"[dry-run]"* ]]
  ! grep -q "tofu .* apply " "$LOG_FILE"
  ! grep -q "update-base64" "$LOG_FILE"
  ! grep -q "^ssh " "$LOG_FILE"
  ! echo "$output" | grep -q "$SECRET_MARKER"
}
