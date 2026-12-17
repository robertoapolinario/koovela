#!/usr/bin/env bats
# Testes do koovela-deploy (T049). Rodar: sh __tests__/run-bats.sh

setup() {
  export STATE_DIR="$BATS_TEST_TMPDIR/state"
  mkdir -p "$STATE_DIR"
  export COSIGN="$BATS_TEST_DIRNAME/stubs/cosign" DOCKER="$BATS_TEST_DIRNAME/stubs/docker"
  export COMPOSE_FILE=/dev/null PROCESSES="gateway core"
  D1="sha256:$(printf 'a%.0s' $(seq 64))"; D2="sha256:$(printf 'b%.0s' $(seq 64))"
  export COSIGN_VALID="$D1 $D2"
  BIN="$BATS_TEST_DIRNAME/../koovela-deploy"
  manifest "$BATS_TEST_TMPDIR/v1.json" 2026.11.27-aaaaaaa "$D1"
  manifest "$BATS_TEST_TMPDIR/v2.json" 2026.11.28-bbbbbbb "$D2"
}

manifest() { # file version digest
  cat > "$1" <<JSON
{"version":"$2","commit":"$(printf '0%.0s' $(seq 40))","built_at":"2026-11-27T00:00:00Z",
 "images":[{"service":"gateway","image":"ghcr.io/k/k/gateway","digest":"$3","platform":"linux/arm64"},
           {"service":"core","image":"ghcr.io/k/k/core","digest":"$3","platform":"linux/arm64"}],
 "sbom":"https://example.invalid/sbom.json",
 "signature":{"issuer":"https://token.actions.githubusercontent.com",
              "identity":"https://github.com/k/k/.github/workflows/deliver.yml@refs/heads/main"}}
JSON
}

@test "deploy saudável registra started → verifying_health → succeeded" {
  HEALTH_CMD=true run "$BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v1.json"
  [ "$status" -eq 0 ]
  [ "$(cat "$STATE_DIR/current")" = 2026.11.27-aaaaaaa ]
  run jq -r .status "$STATE_DIR/deploys.jsonl"
  [ "$output" = "$(printf 'started\nverifying_health\nsucceeded')" ]
  grep -q "pull --quiet gateway core" "$STATE_DIR/docker.calls"
  grep -q 'koovela_deploy_last_status{environment="dev",version="2026.11.27-aaaaaaa",kind="deploy"} 1' "$STATE_DIR/metrics/deploy.prom"
}

@test "recusa imagem sem assinatura do deliver.yml da main" {
  COSIGN_VALID="" HEALTH_CMD=true run "$BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v1.json"
  [ "$status" -ne 0 ]
  [[ "$output" == *"assinatura cosign inválida"* ]]
  [ ! -f "$STATE_DIR/current" ]
  [ ! -f "$STATE_DIR/docker.calls" ]
}

@test "recusa manifesto com identidade de outro workflow" {
  sed -i 's#deliver.yml@refs/heads/main#deliver.yml@refs/heads/feature#' "$BATS_TEST_TMPDIR/v1.json"
  HEALTH_CMD=true run "$BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v1.json"
  [ "$status" -ne 0 ]
  [[ "$output" == *"não é o deliver.yml da main"* ]]
}

@test "falha de readiness volta ao manifest anterior" {
  HEALTH_CMD=true "$BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v1.json"
  : > "$STATE_DIR/docker.calls"
  HEALTH_CMD=false run "$BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v2.json"
  [ "$status" -ne 0 ]
  [[ "$output" == *"revertido automaticamente para 2026.11.27-aaaaaaa"* ]]
  [ "$(cat "$STATE_DIR/current")" = 2026.11.27-aaaaaaa ]
  [ "$(readlink "$STATE_DIR/images.env")" = "$STATE_DIR/images.2026.11.27-aaaaaaa.env" ]
  [ "$(tail -1 "$STATE_DIR/deploys.jsonl" | jq -r .status)" = failed ]
}

@test "segundo deploy concorrente é recusado" {
  mkdir "$STATE_DIR/deploy.lock"; echo "999 agora" > "$STATE_DIR/deploy.lock/owner"
  HEALTH_CMD=true run "$BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v1.json"
  [ "$status" -ne 0 ]
  [[ "$output" == *"outro deploy em andamento"* ]]
  [ -d "$STATE_DIR/deploy.lock" ]
}

@test "produção sem aprovação é recusada; com aprovação grava approved_by" {
  HEALTH_CMD=true run "$BIN" --env production --manifest "$BATS_TEST_TMPDIR/v1.json" --kind promotion
  [ "$status" -ne 0 ]
  HEALTH_CMD=true run "$BIN" --env production --manifest "$BATS_TEST_TMPDIR/v1.json" --kind promotion --approved-by sre-a
  [ "$status" -eq 0 ]
  [ "$(tail -1 "$STATE_DIR/deploys.jsonl" | jq -r .approved_by)" = sre-a ]
}

@test "--rollback volta para a versão anterior em um comando" {
  HEALTH_CMD=true "$BIN" --env production --manifest "$BATS_TEST_TMPDIR/v1.json" --kind promotion --approved-by sre-a
  HEALTH_CMD=true "$BIN" --env production --manifest "$BATS_TEST_TMPDIR/v2.json" --kind promotion --approved-by sre-a
  HEALTH_CMD=true run "$BIN" --env production --rollback
  [ "$status" -eq 0 ]
  [ "$(cat "$STATE_DIR/current")" = 2026.11.27-aaaaaaa ]
  [ "$(tail -1 "$STATE_DIR/deploys.jsonl" | jq -r '.kind + " " + .previous_version')" = "rollback 2026.11.28-bbbbbbb" ]
}

# --- spec 002, T049: migrações antes da troca de versão ---

@test "migra com a imagem nova antes de subir os processos" {
  HEALTH_CMD=true run "$BIN" --env production --manifest "$BATS_TEST_TMPDIR/v1.json" --kind promotion --approved-by sre-a
  [ "$status" -eq 0 ]
  first_up=$(grep -n " up -d " "$STATE_DIR/docker.calls" | head -1 | cut -d: -f1)
  migrate=$(grep -n "run --rm --no-deps migrate migrate --operator deploy:2026.11.27-aaaaaaa" "$STATE_DIR/docker.calls" | cut -d: -f1)
  [ -n "$migrate" ] && [ "$migrate" -lt "$first_up" ]
  grep -q -- "--env-file $STATE_DIR/images.2026.11.27-aaaaaaa.env --profile tasks run" "$STATE_DIR/docker.calls"
  run jq -r .status "$STATE_DIR/deploys.jsonl"
  [ "$output" = "$(printf 'started\nverifying_health\nsucceeded')" ]
}

@test "dev garante 50 tenants sintéticos depois da troca (os próximos releases migram os 50)" {
  HEALTH_CMD=true run "$BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v1.json"
  [ "$status" -eq 0 ]
  seed=$(grep -n "migrate tenant seed --count 50 --operator deploy:2026.11.27-aaaaaaa" "$STATE_DIR/docker.calls" | cut -d: -f1)
  last_up=$(grep -n " up -d " "$STATE_DIR/docker.calls" | tail -1 | cut -d: -f1)
  [ -n "$seed" ] && [ "$seed" -gt "$last_up" ]
}

@test "semente com falha no dev alerta sem desfazer o deploy saudável" {
  SEED_RC=1 HEALTH_CMD=true run "$BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v1.json"
  [ "$status" -eq 0 ]
  [[ "$output" == *"semente de 50 tenants sintéticos falhou"* ]]
  [ "$(tail -1 "$STATE_DIR/deploys.jsonl" | jq -r .status)" = succeeded ]
}

@test "produção não semeia tenants sintéticos" {
  HEALTH_CMD=true run "$BIN" --env production --manifest "$BATS_TEST_TMPDIR/v1.json" --kind promotion --approved-by sre-a
  [ "$status" -eq 0 ]
  ! grep -q "tenant seed" "$STATE_DIR/docker.calls"
}

@test "canário com falha (saída 1) para o release sem trocar a versão" {
  HEALTH_CMD=true "$BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v1.json"
  : > "$STATE_DIR/docker.calls"
  MIGRATE_RC=1 HEALTH_CMD=true run "$BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v2.json"
  [ "$status" -ne 0 ]
  [[ "$output" == *"migração falhou; release parado antes da troca de versão"* ]]
  ! grep -q " up -d " "$STATE_DIR/docker.calls"
  [ "$(cat "$STATE_DIR/current")" = 2026.11.27-aaaaaaa ]
  [ "$(tail -1 "$STATE_DIR/deploys.jsonl" | jq -r .status)" = failed ]
}

@test "falha isolada (saída 3) alerta e segue com o release" {
  MIGRATE_RC=3 HEALTH_CMD=true run "$BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v1.json"
  [ "$status" -eq 0 ]
  [[ "$output" == *"migration_pending; release segue"* ]]
  [ "$(cat "$STATE_DIR/current")" = 2026.11.27-aaaaaaa ]
}

@test "--rollback não roda migração" {
  HEALTH_CMD=true "$BIN" --env production --manifest "$BATS_TEST_TMPDIR/v1.json" --kind promotion --approved-by sre-a
  HEALTH_CMD=true "$BIN" --env production --manifest "$BATS_TEST_TMPDIR/v2.json" --kind promotion --approved-by sre-a
  : > "$STATE_DIR/docker.calls"
  HEALTH_CMD=true run "$BIN" --env production --rollback
  [ "$status" -eq 0 ]
  ! grep -q "migrate" "$STATE_DIR/docker.calls"
}

@test "exporta PRIVATE_IP do HOST_ENV para a interpolação do Compose" {
  printf 'PRIVATE_IP=192.168.0.79\n' > "$BATS_TEST_TMPDIR/app.env"
  cat > "$BATS_TEST_TMPDIR/docker-stub" <<STUB
#!/bin/sh
echo "PRIVATE_IP=\${PRIVATE_IP:-}" >> "\$STATE_DIR/docker.env"
exec "$DOCKER" "\$@"
STUB
  chmod +x "$BATS_TEST_TMPDIR/docker-stub"
  unset PRIVATE_IP
  HOST_ENV="$BATS_TEST_TMPDIR/app.env" HEALTH_CMD=true DOCKER="$BATS_TEST_TMPDIR/docker-stub" \
    run "$BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v1.json"
  [ "$status" -eq 0 ]
  grep -qx "PRIVATE_IP=192.168.0.79" "$STATE_DIR/docker.env"
}

# --- contract adiada para depois da troca de versão (REQ-TEN-036) ---

@test "contract bloqueada fica para depois da troca: expand antes, execução completa depois" {
  HEALTH_CMD=true run "$BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v1.json"
  [ "$status" -eq 0 ]
  first_up=$(grep -n " up -d " "$STATE_DIR/docker.calls" | head -1 | cut -d: -f1)
  last_up=$(grep -n " up -d " "$STATE_DIR/docker.calls" | tail -1 | cut -d: -f1)
  before=$(grep -n "migrate migrate --operator deploy:2026.11.27-aaaaaaa --defer-blocked-contracts" "$STATE_DIR/docker.calls" | cut -d: -f1)
  after=$(grep -n "migrate migrate --operator deploy-contract:2026.11.27-aaaaaaa" "$STATE_DIR/docker.calls" | cut -d: -f1)
  [ -n "$before" ] && [ "$before" -lt "$first_up" ]
  [ -n "$after" ] && [ "$after" -gt "$last_up" ]
}

@test "falha na execução depois da troca alerta e mantém a versão nova" {
  CONTRACT_RC=1 HEALTH_CMD=true run "$BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v1.json"
  [ "$status" -eq 0 ]
  [[ "$output" == *"migração adiada de 2026.11.27-aaaaaaa falhou (saída 1)"* ]]
  [ "$(cat "$STATE_DIR/current")" = 2026.11.27-aaaaaaa ]
  [ "$(tail -1 "$STATE_DIR/deploys.jsonl" | jq -r .status)" = succeeded ]
}

@test "--rollback não roda a execução depois da troca" {
  HEALTH_CMD=true "$BIN" --env production --manifest "$BATS_TEST_TMPDIR/v1.json" --kind promotion --approved-by sre-a
  HEALTH_CMD=true "$BIN" --env production --manifest "$BATS_TEST_TMPDIR/v2.json" --kind promotion --approved-by sre-a
  : > "$STATE_DIR/docker.calls"
  HEALTH_CMD=true run "$BIN" --env production --rollback
  [ "$status" -eq 0 ]
  ! grep -q "deploy-contract" "$STATE_DIR/docker.calls"
}
