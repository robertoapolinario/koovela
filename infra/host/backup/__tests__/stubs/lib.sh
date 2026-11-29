# lib.sh de teste: mesmas funções do host, sem segredos nem systemd.
set -eu
S=$STUB_DIR/secrets
with_oci() { "$@"; }
with_r2() { "$@"; }
write_metrics() { echo "metrics $*" >> "$STUB_DIR/calls"; }
log_event() { echo "$1" >> "$STUB_DIR/events"; }
