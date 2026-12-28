#!/usr/bin/env bats
# Testes da limpeza de disco e proteção pré-deploy (000-dev-disco-e-runner).
# Rodar: sh __tests__/run-bats.sh

setup() {
  export STATE_DIR="$BATS_TEST_TMPDIR/state"
  export SECRETS_DIR="$BATS_TEST_TMPDIR/secrets"
  export RUNNER_DIAG_DIR="$BATS_TEST_TMPDIR/runner_diag"
  mkdir -p "$STATE_DIR" "$SECRETS_DIR" "$RUNNER_DIAG_DIR"

  export COSIGN="$BATS_TEST_DIRNAME/stubs/cosign"
  export DOCKER="$BATS_TEST_TMPDIR/docker-stub"
  export JOURNALCTL="$BATS_TEST_TMPDIR/journalctl-stub"
  export COMPOSE_FILE=/dev/null
  export PROCESSES="gateway core"
  export MIGRATE=0

  D_CURR="sha256:$(printf '1%.0s' $(seq 64))"
  D_PREV="sha256:$(printf '2%.0s' $(seq 64))"
  D_OLD="sha256:$(printf '3%.0s' $(seq 64))"
  D_MIG_CURR="sha256:$(printf '4%.0s' $(seq 64))"
  D_RT_PREV="sha256:$(printf '5%.0s' $(seq 64))"
  D_USED="sha256:$(printf '6%.0s' $(seq 64))"
  D_OTHER="sha256:$(printf '7%.0s' $(seq 64))"
  D_NEW="sha256:$(printf '8%.0s' $(seq 64))"
  export COSIGN_VALID="$D_CURR $D_PREV $D_OLD $D_NEW"

  DEPLOY_BIN="$BATS_TEST_DIRNAME/../koovela-deploy"
  CLEANUP_BIN="$BATS_TEST_DIRNAME/../disk-cleanup.sh"

  cat > "$BATS_TEST_TMPDIR/images.list" <<EOF
ghcr.io/robertoapolinario/koovela/gateway 2026.12.20-curr $D_CURR sha256:idcurr
ghcr.io/robertoapolinario/koovela/gateway 2026.12.19-prev $D_PREV sha256:idprev
ghcr.io/robertoapolinario/koovela/gateway 2026.12.10-old $D_OLD sha256:idold
ghcr.io/robertoapolinario/koovela/migrate 2026.12.20-curr $D_MIG_CURR sha256:idmigcurr
ghcr.io/robertoapolinario/koovela/restore-tools 2026.12.19-prev $D_RT_PREV sha256:idrtprev
ghcr.io/robertoapolinario/koovela/core 2026.12.01-used $D_USED sha256:idused
mysql 8.4 $D_OTHER sha256:idmysql
EOF

  echo "ghcr.io/robertoapolinario/koovela/core@$D_USED" > "$BATS_TEST_TMPDIR/containers.list"
  echo "c1" > "$BATS_TEST_TMPDIR/container_ids.list"
  echo "sha256:idused" > "$BATS_TEST_TMPDIR/container_images.list"

  cat > "$DOCKER" <<STUB
#!/bin/sh
echo "docker \$*" >> "\$STATE_DIR/docker.calls"
case "\$1 \$2" in
  "images --digests")
    cat "$BATS_TEST_TMPDIR/images.list"
    exit 0
    ;;
  "ps -a")
    cat "$BATS_TEST_TMPDIR/containers.list"
    exit 0
    ;;
  "ps -aq")
    cat "$BATS_TEST_TMPDIR/container_ids.list"
    exit 0
    ;;
  "inspect --format")
    cat "$BATS_TEST_TMPDIR/container_images.list"
    exit 0
    ;;
  "image rm")
    if [ "\${DOCKER_RM_FAIL:-0}" = "1" ]; then
      echo "simulated rm failure" >&2
      exit 1
    fi
    echo "\$3" >> "\$STATE_DIR/removed.images"
    exit 0
    ;;
esac
exit 0
STUB
  chmod +x "$DOCKER"

  cat > "$JOURNALCTL" <<STUB
#!/bin/sh
echo "journalctl \$*" >> "\$STATE_DIR/journalctl.calls"
exit "\${JOURNALCTL_RC:-0}"
STUB
  chmod +x "$JOURNALCTL"

  echo "2026.12.20-curr" > "$STATE_DIR/current"
  echo "2026.12.19-prev" > "$STATE_DIR/previous"
  cat > "$STATE_DIR/images.2026.12.20-curr.env" <<EOF
KOOVELA_VERSION=2026.12.20-curr
IMAGE_GATEWAY=ghcr.io/robertoapolinario/koovela/gateway@$D_CURR
IMAGE_MIGRATE=ghcr.io/robertoapolinario/koovela/migrate@$D_MIG_CURR
EOF
  cat > "$STATE_DIR/images.2026.12.19-prev.env" <<EOF
KOOVELA_VERSION=2026.12.19-prev
IMAGE_GATEWAY=ghcr.io/robertoapolinario/koovela/gateway@$D_PREV
IMAGE_RESTORE_TOOLS=ghcr.io/robertoapolinario/koovela/restore-tools@$D_RT_PREV
EOF

  manifest "$BATS_TEST_TMPDIR/vnew.json" 2026.12.28-new "$D_NEW"
}

manifest() { # file version digest
  cat > "$1" <<JSON
{"version":"$2","commit":"$(printf '0%.0s' $(seq 40))","built_at":"2026-12-28T00:00:00Z",
 "images":[{"service":"gateway","image":"ghcr.io/robertoapolinario/koovela/gateway","digest":"$3","platform":"linux/arm64"},
           {"service":"core","image":"ghcr.io/robertoapolinario/koovela/core","digest":"$3","platform":"linux/arm64"}],
 "sbom":"https://example.invalid/sbom.json",
 "signature":{"issuer":"https://token.actions.githubusercontent.com",
              "identity":"https://github.com/k/k/.github/workflows/deliver.yml@refs/heads/main"}}
JSON
}

@test "limpeza guarda imagens da versão atual e anterior (incluindo migrate e restore-tools), imagens com contêiner e imagens externas" {
  run "$CLEANUP_BIN" --images-only
  [ "$status" -eq 0 ]
  [ -f "$STATE_DIR/removed.images" ]
  grep -qx "ghcr.io/robertoapolinario/koovela/gateway@$D_OLD" "$STATE_DIR/removed.images"
  [ "$(wc -l < "$STATE_DIR/removed.images" | tr -d ' ')" -eq 1 ]
  ! grep -q "prune" "$STATE_DIR/docker.calls"
  ! grep -q "down -v" "$STATE_DIR/docker.calls"
}

@test "limpeza nunca usa docker system prune --volumes, docker volume prune nem docker compose down -v" {
  ! grep -Eq 'docker[[:space:]]+system[[:space:]]+prune.*--volumes|docker[[:space:]]+volume[[:space:]]+prune|docker[[:space:]]+compose[[:space:]]+down[[:space:]]+-v' "$CLEANUP_BIN"
  ! grep -Eq 'docker[[:space:]]+system[[:space:]]+prune.*--volumes|docker[[:space:]]+volume[[:space:]]+prune|docker[[:space:]]+compose[[:space:]]+down[[:space:]]+-v' "$DEPLOY_BIN"
}

@test "koovela-deploy limpa imagens antigas antes do pull quando há menos de 15 GB livres e segue se ficar >= 5 GB" {
  HEALTH_CMD=true DISK_FREE_KB_CMD="echo 10485760" run "$DEPLOY_BIN" --env dev --manifest "$BATS_TEST_TMPDIR/vnew.json"
  [ "$status" -eq 0 ]
  grep -qx "ghcr.io/robertoapolinario/koovela/gateway@$D_OLD" "$STATE_DIR/removed.images"
  rm_line=$(grep -n "image rm ghcr.io/robertoapolinario/koovela/gateway@$D_OLD" "$STATE_DIR/docker.calls" | head -1 | cut -d: -f1)
  pull_line=$(grep -n "pull --quiet gateway core" "$STATE_DIR/docker.calls" | head -1 | cut -d: -f1)
  [ -n "$rm_line" ] && [ -n "$pull_line" ] && [ "$rm_line" -lt "$pull_line" ]
  [ "$(cat "$STATE_DIR/current")" = 2026.12.28-new ]
}

@test "koovela-deploy recusa deploy com alerta sem trocar versão se continuar abaixo de 5 GB após limpeza" {
  HEALTH_CMD=true DISK_FREE_KB_CMD="echo 4194304" run "$DEPLOY_BIN" --env dev --manifest "$BATS_TEST_TMPDIR/vnew.json"
  [ "$status" -ne 0 ]
  [[ "$output" == *"ALERTA:"* ]]
  [[ "$output" == *"abaixo de 5 GB"* ]]
  [ "$(cat "$STATE_DIR/current")" = 2026.12.20-curr ]
  ! grep -q "pull --quiet" "$STATE_DIR/docker.calls"
  [ "$(tail -1 "$STATE_DIR/deploys.jsonl" | jq -r .status)" = failed ]
}

@test "koovela-deploy roda limpeza após deploy com sucesso mesmo com espaço suficiente" {
  HEALTH_CMD=true DISK_FREE_KB_CMD="echo 52428800" run "$DEPLOY_BIN" --env dev --manifest "$BATS_TEST_TMPDIR/vnew.json"
  [ "$status" -eq 0 ]
  pull_line=$(grep -n "pull --quiet gateway core" "$STATE_DIR/docker.calls" | head -1 | cut -d: -f1)
  rm_line=$(grep -n "image rm ghcr.io/robertoapolinario/koovela/gateway@$D_OLD" "$STATE_DIR/docker.calls" | head -1 | cut -d: -f1)
  [ -n "$rm_line" ] && [ -n "$pull_line" ] && [ "$rm_line" -gt "$pull_line" ]
  [ "$(cat "$STATE_DIR/current")" = 2026.12.28-new ]
}

@test "falha na limpeza gera alerta e não derruba o deploy" {
  DOCKER_RM_FAIL=1 HEALTH_CMD=true DISK_FREE_KB_CMD="echo 52428800" run "$DEPLOY_BIN" --env dev --manifest "$BATS_TEST_TMPDIR/vnew.json"
  [ "$status" -eq 0 ]
  [[ "$output" == *"ALERTA:"* ]]
  [[ "$output" == *"limpeza de imagens falhou"* ]]
  [ "$(cat "$STATE_DIR/current")" = 2026.12.28-new ]
  [ "$(tail -1 "$STATE_DIR/deploys.jsonl" | jq -r .status)" = succeeded ]
}

@test "modo diário remove logs do runner > 7 dias, executa journalctl --vacuum-size=500M e alerta quando disco > 80%" {
  touch -d "10 days ago" "$RUNNER_DIAG_DIR/Worker_old.log"
  touch -d "10 days ago" "$RUNNER_DIAG_DIR/Runner_old.log"
  touch -d "2 days ago" "$RUNNER_DIAG_DIR/Worker_recent.log"
  touch -d "10 days ago" "$RUNNER_DIAG_DIR/Other.log"

  DISK_USED_PCT_CMD="echo 85" run "$CLEANUP_BIN"
  [ "$status" -eq 0 ]
  [ ! -f "$RUNNER_DIAG_DIR/Worker_old.log" ]
  [ ! -f "$RUNNER_DIAG_DIR/Runner_old.log" ]
  [ -f "$RUNNER_DIAG_DIR/Worker_recent.log" ]
  [ -f "$RUNNER_DIAG_DIR/Other.log" ]
  grep -qx "journalctl --vacuum-size=500M" "$STATE_DIR/journalctl.calls"
  grep -qx "ghcr.io/robertoapolinario/koovela/gateway@$D_OLD" "$STATE_DIR/removed.images"
  [[ "$output" == *"ALERTA:"* ]]
  [[ "$output" == *"85%"* ]]
}

@test "modo diário não alerta quando uso de disco está em 80% ou menos" {
  DISK_USED_PCT_CMD="echo 80" run "$CLEANUP_BIN"
  [ "$status" -eq 0 ]
  [[ "$output" != *"ALERTA:"* ]]
}
