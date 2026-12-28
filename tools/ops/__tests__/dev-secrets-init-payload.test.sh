#!/usr/bin/env bats
# Testes das correções de backend S3 do tofu init e payload do oci update-base64 (dev-secrets.sh).
# Rodar: sh tools/ops/__tests__/run-bats.sh

setup() {
  unset TOFU_BACKEND_ENDPOINT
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
  export PAYLOADS_LOG="$TEST_TMP/payloads.jsonl"
  export PLAN_JSON_FIXTURE="$TEST_TMP/plan.json"
  export SECRET_MARKER="ULTRA_SECRET_INIT_PAYLOAD_MARKER_7a6b5c4d"
  export MOCK_NS="koovela-dev-ns"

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
echo "oci \$*" >> "$LOG_FILE"
case "\$1 \$2 \$3" in
  "iam compartment get")
    echo "$TF_VAR_compartment_id"
    exit 0
    ;;
  "os ns get")
    if [ "\${NS_FAIL:-0}" = "1" ]; then
      echo "simulated ns error" >&2
      exit 1
    fi
    if [ "\${NS_EMPTY:-0}" = "1" ]; then
      exit 0
    fi
    echo "$MOCK_NS"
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
    echo "1"
    exit 0
    ;;
  "vault secret update-base64")
    file=""
    prev=""
    for arg in "\$@"; do
      if [ "\$prev" = "--from-json" ]; then file="\${arg#file://}"; fi
      prev="\$arg"
    done
    if [ -n "\$file" ] && [ -f "\$file" ]; then
      # Registra apenas a estrutura (chaves presentes) sem gravar o valor do segredo no log.
      jq -c '{keys: (keys | sort), has_secretId: (has("secretId")), has_secretContentContent: (has("secretContentContent")), has_secretContent: (has("secretContent")), secretId_ok: (.secretId | startswith("ocid1.vaultsecret."))}' "\$file" >> "$PAYLOADS_LOG"
    fi
    exit 0
    ;;
esac
exit 0
STUB
  chmod +x "$OCI"

  cat > "$SSH" <<STUB
#!/bin/sh
echo "ssh \$*" >> "$LOG_FILE"
cat >/dev/null
exit 0
STUB
  chmod +x "$SSH"

  cat > "$PLAN_JSON_FIXTURE" <<'JSON'
{"resource_changes": []}
JSON
}

@test "tofu init recebe backend-config com endpoint S3 do namespace OCI e update-base64 usa secretContentContent sem vazar segredo" {
  run sh "$SCRIPT"
  [ "$status" -eq 0 ]

  # a) tofu init recebe -backend-config=endpoints={s3="https://<ns>.compat.objectstorage.sa-saopaulo-1.oraclecloud.com"}
  grep -Fq -- "-backend-config=endpoints={s3=\"https://${MOCK_NS}.compat.objectstorage.sa-saopaulo-1.oraclecloud.com\"}" "$LOG_FILE"

  # b) update-base64 --from-json recebe JSON com secretId e secretContentContent (sem secretContent)
  [ "$(wc -l < "$PAYLOADS_LOG" | tr -d ' ')" -eq 5 ]
  run jq -e 'all(.has_secretId == true and .has_secretContentContent == true and .has_secretContent == false and .secretId_ok == true)' -s "$PAYLOADS_LOG"
  [ "$status" -eq 0 ]

  # c) nenhum valor de segredo aparece na saída ou no log
  ! echo "$output" | grep -q "$SECRET_MARKER"
  ! grep -q "$SECRET_MARKER" "$LOG_FILE"
  ! grep -q "$SECRET_MARKER" "$PAYLOADS_LOG"
}

@test "falha com mensagem clara se oci os ns get falhar ou vier vazio" {
  NS_FAIL=1 run sh "$SCRIPT"
  [ "$status" -ne 0 ]
  [[ "$output" == *"oci os ns get"* ]]

  NS_EMPTY=1 run sh "$SCRIPT"
  [ "$status" -ne 0 ]
  [[ "$output" == *"oci os ns get"* ]]
}
