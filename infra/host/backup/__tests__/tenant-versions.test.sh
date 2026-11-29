#!/usr/bin/env bats
# T088 — o backup diário leva a versão de cada tenant no instante do dump.

setup() {
  export STUB_DIR="$BATS_TEST_TMPDIR"
  export PATH="$BATS_TEST_DIRNAME/stubs:$PATH" KOOVELA_LIB="$BATS_TEST_DIRNAME/stubs/lib.sh" KOOVELA_ENV=staging
  mkdir -p "$STUB_DIR/secrets" && echo root > "$STUB_DIR/secrets/mysql_root_password"
  printf 't_aaaa\tcatalog\t2\nt_bbbb\tcatalog\t2\n' > "$STUB_DIR/versions.1"
  BIN="$BATS_TEST_DIRNAME/../backup-daily.sh"
  # o script grava em /srv/koovela/backup; no teste, numa pasta temporária
  sed "s#/srv/koovela/backup#$STUB_DIR/backup#" "$BIN" > "$STUB_DIR/backup-daily.sh"
}

@test "versões iguais antes e depois do dump: tenant-versions.tsv no snapshot e tag ok" {
  run sh "$STUB_DIR/backup-daily.sh"
  [ "$status" -eq 0 ]
  grep -q "tenant-versions.tsv" "$STUB_DIR/restic-files"
  grep -q -- "--tag tenant-versions=ok" "$STUB_DIR/calls"
  [ "$(grep -c '^restic backup' "$STUB_DIR/calls")" -eq 2 ]
  grep -q platform.backup.completed.v1 "$STUB_DIR/events"
}

@test "migração durante o backup: o backup termina, sem versões e com a marca migrating" {
  printf 't_aaaa\tcatalog\t3\nt_bbbb\tcatalog\t2\n' > "$STUB_DIR/versions.2"
  run sh "$STUB_DIR/backup-daily.sh"
  [ "$status" -eq 0 ]
  ! grep -q "tenant-versions.tsv" "$STUB_DIR/restic-files"
  grep -q -- "--tag tenant-versions=migrating" "$STUB_DIR/calls"
  grep -q platform.backup.completed.v1 "$STUB_DIR/events"
  # o backup não disputa a trava da migração
  ! grep -q "GET_LOCK" "$STUB_DIR/calls"
}
