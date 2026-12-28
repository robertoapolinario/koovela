#!/usr/bin/env bats
# Testes da autoatualização do host no dev e manutenção mensal de partições (000-dev-servidor-se-atualiza).
# Rodar: sh __tests__/run-bats.sh

setup() {
  export STATE_DIR="$BATS_TEST_TMPDIR/state"
  export SECRETS_DIR="$BATS_TEST_TMPDIR/secrets"
  export BIN_DIR="$BATS_TEST_TMPDIR/bin"
  export SYSTEMD_DIR="$BATS_TEST_TMPDIR/systemd"
  export ETC_DIR="$BATS_TEST_TMPDIR/etc"
  export SYSTEMCTL="$BATS_TEST_TMPDIR/systemctl-stub"
  export COSIGN="$BATS_TEST_DIRNAME/stubs/cosign"
  export DOCKER="$BATS_TEST_DIRNAME/stubs/docker"
  export COMPOSE_FILE=/dev/null
  export PROCESSES="gateway core"
  export MIGRATE=0

  mkdir -p "$STATE_DIR" "$SECRETS_DIR" "$BIN_DIR" "$SYSTEMD_DIR" "$ETC_DIR"

  # Arquivos de configuração do host que NUNCA podem ser tocados.
  echo "PRIVATE_IP=10.0.0.1" > "$ETC_DIR/app.env"
  echo "KOOVELA_ENV=dev" > "$ETC_DIR/data.env"
  echo "secret=ocid1" > "$ETC_DIR/secrets.ocids"
  export HOST_ENV="$ETC_DIR/app.env"
  export DATA_ENV="$ETC_DIR/data.env"

  cat > "$SYSTEMCTL" <<STUB
#!/bin/sh
echo "systemctl \$*" >> "$STATE_DIR/systemctl.calls"
exit 0
STUB
  chmod +x "$SYSTEMCTL"

  # Repositório oficial simulado (bare) + clone em REPO_DIR.
  export ORIGIN_REPO="$BATS_TEST_TMPDIR/origin.git"
  export WORK_REPO="$BATS_TEST_TMPDIR/work"
  export REPO_DIR="$BATS_TEST_TMPDIR/opt-koovela"
  export REPO_URL="$ORIGIN_REPO"

  git init --bare -b main "$ORIGIN_REPO" >/dev/null 2>&1
  git clone "$ORIGIN_REPO" "$WORK_REPO" >/dev/null 2>&1
  git -C "$WORK_REPO" config user.email "test@koovela.com"
  git -C "$WORK_REPO" config user.name "Test"

  mkdir -p "$WORK_REPO/infra/host/koovela-deploy" "$WORK_REPO/infra/host/backup" "$WORK_REPO/infra/host/systemd"
  printf '#!/bin/sh\necho deploy-v1\n' > "$WORK_REPO/infra/host/koovela-deploy/koovela-deploy"
  printf '#!/bin/sh\necho secrets-v1\n' > "$WORK_REPO/infra/host/koovela-deploy/secrets.sh"
  printf '#!/bin/sh\necho backup-v1\n' > "$WORK_REPO/infra/host/backup/backup-daily.sh"
  printf '[Unit]\nDescription=svc-v1\n' > "$WORK_REPO/infra/host/systemd/koovela-test.service"
  git -C "$WORK_REPO" add .
  git -C "$WORK_REPO" commit -m "v1" >/dev/null 2>&1
  git -C "$WORK_REPO" push origin main >/dev/null 2>&1
  C1=$(git -C "$WORK_REPO" rev-parse HEAD)

  # v2 na main com scripts e unidade atualizados.
  printf '#!/bin/sh\necho deploy-v2\n' > "$WORK_REPO/infra/host/koovela-deploy/koovela-deploy"
  printf '[Unit]\nDescription=svc-v2\n' > "$WORK_REPO/infra/host/systemd/koovela-test.service"
  git -C "$WORK_REPO" add .
  git -C "$WORK_REPO" commit -m "v2" >/dev/null 2>&1
  git -C "$WORK_REPO" push origin main >/dev/null 2>&1
  C2=$(git -C "$WORK_REPO" rev-parse HEAD)

  # Commit fora de origin/main (em branch paralela).
  git -C "$WORK_REPO" checkout -b side-branch "$C1" >/dev/null 2>&1
  printf '#!/bin/sh\necho evil\n' > "$WORK_REPO/infra/host/koovela-deploy/koovela-deploy"
  git -C "$WORK_REPO" add .
  git -C "$WORK_REPO" commit -m "side" >/dev/null 2>&1
  C_SIDE=$(git -C "$WORK_REPO" rev-parse HEAD)
  git -C "$WORK_REPO" push origin side-branch >/dev/null 2>&1
  git -C "$WORK_REPO" checkout main >/dev/null 2>&1

  # Clone inicial no "host" parado em C1.
  git clone "$ORIGIN_REPO" "$REPO_DIR" >/dev/null 2>&1
  git -C "$REPO_DIR" checkout --detach "$C1" >/dev/null 2>&1

  # Pre-instala v1 em BIN_DIR / SYSTEMD_DIR.
  cp "$WORK_REPO/infra/host/koovela-deploy/secrets.sh" "$BIN_DIR/koovela-sync-secrets"
  cp "$WORK_REPO/infra/host/backup/backup-daily.sh" "$BIN_DIR/backup-daily.sh"
  git -C "$REPO_DIR" show "$C1:infra/host/koovela-deploy/koovela-deploy" > "$BIN_DIR/koovela-deploy"
  chmod 0755 "$BIN_DIR/koovela-deploy" "$BIN_DIR/koovela-sync-secrets" "$BIN_DIR/backup-daily.sh"
  git -C "$REPO_DIR" show "$C1:infra/host/systemd/koovela-test.service" > "$SYSTEMD_DIR/koovela-test.service"

  D1="sha256:$(printf 'a%.0s' $(seq 64))"
  D2="sha256:$(printf 'b%.0s' $(seq 64))"
  D3="sha256:$(printf 'c%.0s' $(seq 64))"
  export COSIGN_VALID="$D1 $D2 $D3"

  DEPLOY_BIN="$BATS_TEST_DIRNAME/../koovela-deploy"
  PARTITIONS_BIN="$BATS_TEST_DIRNAME/../partitions-monthly.sh"

  manifest "$BATS_TEST_TMPDIR/v1.json" 2026.12.27-v1 "$C1" "$D1"
  manifest "$BATS_TEST_TMPDIR/v2.json" 2026.12.28-v2 "$C2" "$D2"
  manifest "$BATS_TEST_TMPDIR/vside.json" 2026.12.28-side "$C_SIDE" "$D3"
}

manifest() { # file version commit digest
  cat > "$1" <<JSON
{"version":"$2","commit":"$3","built_at":"2026-12-28T00:00:00Z",
 "images":[{"service":"gateway","image":"ghcr.io/k/k/gateway","digest":"$4","platform":"linux/arm64"},
           {"service":"core","image":"ghcr.io/k/k/core","digest":"$4","platform":"linux/arm64"}],
 "sbom":"https://example.invalid/sbom.json",
 "signature":{"issuer":"https://token.actions.githubusercontent.com",
              "identity":"https://github.com/k/k/.github/workflows/deliver.yml@refs/heads/main"}}
JSON
}

@test "dev atualiza /opt/koovela para commit da main, reinstala só o que mudou, roda daemon-reload e não toca env files" {
  secrets_inode_before=$(stat -c '%i' "$BIN_DIR/koovela-sync-secrets")
  deploy_inode_before=$(stat -c '%i' "$BIN_DIR/koovela-deploy")

  HEALTH_CMD=true run "$DEPLOY_BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v2.json"
  [ "$status" -eq 0 ]
  [ "$(git -C "$REPO_DIR" rev-parse HEAD)" = "$C2" ]

  # Arquivo alterado foi trocado atomicamente (novo inode) com novo conteúdo.
  deploy_inode_after=$(stat -c '%i' "$BIN_DIR/koovela-deploy")
  [ "$deploy_inode_before" != "$deploy_inode_after" ]
  grep -q "deploy-v2" "$BIN_DIR/koovela-deploy"

  # Arquivo inalterado manteve o mesmo inode.
  secrets_inode_after=$(stat -c '%i' "$BIN_DIR/koovela-sync-secrets")
  [ "$secrets_inode_before" = "$secrets_inode_after" ]

  # Unidade alterada e daemon-reload executado.
  grep -q "svc-v2" "$SYSTEMD_DIR/koovela-test.service"
  grep -qx "systemctl daemon-reload" "$STATE_DIR/systemctl.calls"

  # Arquivos de configuração nunca tocados.
  [ "$(cat "$ETC_DIR/app.env")" = "PRIVATE_IP=10.0.0.1" ]
  [ "$(cat "$ETC_DIR/data.env")" = "KOOVELA_ENV=dev" ]
  [ "$(cat "$ETC_DIR/secrets.ocids")" = "secret=ocid1" ]
}

@test "dev recusa commit fora de origin/main com alerta antes de trocar versão" {
  HEALTH_CMD=true run "$DEPLOY_BIN" --env dev --manifest "$BATS_TEST_TMPDIR/vside.json"
  [ "$status" -ne 0 ]
  [[ "$output" == *"ALERTA:"* ]]
  [[ "$output" == *"origin/main"* ]]
  [ "$(git -C "$REPO_DIR" rev-parse HEAD)" = "$C1" ]
  [ ! -f "$STATE_DIR/current" ]
  [ ! -f "$STATE_DIR/docker.calls" ]
}

@test "dev volta /opt/koovela para commit da versão restaurada na falha de saúde" {
  HEALTH_CMD=true "$DEPLOY_BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v1.json"
  HEALTH_CMD=false run "$DEPLOY_BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v2.json"
  [ "$status" -ne 0 ]
  [ "$(cat "$STATE_DIR/current")" = 2026.12.27-v1 ]
  [ "$(git -C "$REPO_DIR" rev-parse HEAD)" = "$C1" ]
  grep -q "deploy-v1" "$BIN_DIR/koovela-deploy"
}

@test "dev volta /opt/koovela para commit da versão anterior no --rollback" {
  HEALTH_CMD=true "$DEPLOY_BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v1.json"
  HEALTH_CMD=true "$DEPLOY_BIN" --env dev --manifest "$BATS_TEST_TMPDIR/v2.json"
  [ "$(git -C "$REPO_DIR" rev-parse HEAD)" = "$C2" ]

  HEALTH_CMD=true run "$DEPLOY_BIN" --env dev --rollback
  [ "$status" -eq 0 ]
  [ "$(cat "$STATE_DIR/current")" = 2026.12.27-v1 ]
  [ "$(git -C "$REPO_DIR" rev-parse HEAD)" = "$C1" ]
}

@test "produção não atualiza /opt/koovela" {
  HEALTH_CMD=true run "$DEPLOY_BIN" --env production --manifest "$BATS_TEST_TMPDIR/v2.json" --kind promotion --approved-by sre-a
  [ "$status" -eq 0 ]
  [ "$(git -C "$REPO_DIR" rev-parse HEAD)" = "$C1" ]
  [ ! -f "$STATE_DIR/systemctl.calls" ]
}

@test "partitions-monthly executa partitions-cli.ts com imagem migrate da versão atual e respeita deploy.lock" {
  echo "2026.12.27-v1" > "$STATE_DIR/current"
  echo "IMAGE_MIGRATE=ghcr.io/k/k/migrate@sha256:1111" > "$STATE_DIR/images.2026.12.27-v1.env"

  # Com deploy.lock ocupado, não executa docker.
  mkdir "$STATE_DIR/deploy.lock"
  run "$PARTITIONS_BIN"
  [ "$status" -eq 0 ]
  [ ! -f "$STATE_DIR/docker.calls" ]
  rmdir "$STATE_DIR/deploy.lock"

  # Sem lock, roda partitions-cli.ts via imagem migrate e libera o lock.
  run "$PARTITIONS_BIN"
  [ "$status" -eq 0 ]
  [ ! -d "$STATE_DIR/deploy.lock" ]
  grep -q -- "--env-file $STATE_DIR/images.2026.12.27-v1.env --profile tasks run --rm --no-deps --entrypoint node migrate infra/migrations/src/partitions-cli.ts" "$STATE_DIR/docker.calls"
}

@test "partitions-monthly alerta e sai com erro se a manutenção falhar" {
  echo "2026.12.27-v1" > "$STATE_DIR/current"
  echo "IMAGE_MIGRATE=ghcr.io/k/k/migrate@sha256:1111" > "$STATE_DIR/images.2026.12.27-v1.env"
  cat > "$BATS_TEST_TMPDIR/docker-fail" <<STUB
#!/bin/sh
exit 1
STUB
  chmod +x "$BATS_TEST_TMPDIR/docker-fail"

  DOCKER="$BATS_TEST_TMPDIR/docker-fail" run "$PARTITIONS_BIN"
  [ "$status" -ne 0 ]
  [[ "$output" == *"ALERTA:"* ]]
  [ ! -d "$STATE_DIR/deploy.lock" ]
}
