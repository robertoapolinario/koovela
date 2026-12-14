#!/bin/sh
# Copia os segredos do OCI Vault para /etc/koovela/secrets (Docker secrets) — REQ-FND-081.
# Autenticação por instance principal: nenhuma credencial no host nem no repositório.
# A pasta é um tmpfs: os segredos ficam só em memória e somem no reboot (a sincronização roda no boot).
# Proteção no host: a pasta é 0750 root:docker (só root e o grupo docker atravessam). Os arquivos são
# 0644 porque o Compose monta cada um no contêiner com as permissões do host, e os processos dos
# contêineres rodam sem privilégio (mysql, node, cloudflared): com 0640 eles não liam o segredo.
# Lista de segredos: /etc/koovela/secrets.list (nome por linha; OCID em /etc/koovela/secrets.ocids "nome ocid").
set -eu
DIR=/etc/koovela/secrets
OCIDS=/etc/koovela/secrets.ocids
[ -f "$OCIDS" ] || { echo "sem $OCIDS" >&2; exit 1; }
umask 077
if ! mountpoint -q "$DIR"; then
  mkdir -p "$DIR"
  mount -t tmpfs -o mode=0750,size=8m,nosuid,nodev,noexec tmpfs "$DIR"
  chgrp docker "$DIR"
fi
changed=0
while read -r name ocid; do
  [ -n "$name" ] || continue
  tmp=$(mktemp)
  oci secrets secret-bundle get --auth instance_principal --secret-id "$ocid" --stage CURRENT \
    --query 'data."secret-bundle-content".content' --raw-output | base64 -d > "$tmp"
  if ! cmp -s "$tmp" "$DIR/$name" 2>/dev/null; then
    mv "$tmp" "$DIR/$name"; chgrp docker "$DIR/$name"; chmod 0644 "$DIR/$name"; changed=1
    echo "segredo atualizado: $name"   # só o nome, nunca o valor
  else
    rm -f "$tmp"; chmod 0644 "$DIR/$name"   # hosts antigos tinham 0640
  fi
done < "$OCIDS"
# Segredo novo → recria os contêineres que o usam (rotação, REQ-FND-083).
# Na dev-hml-01 a pilha é app-host.yml + db-host.yml + dev-hml.yml (COMPOSE_FILE em /etc/koovela/compose.env).
COMPOSE_FILE=app-host.yml
[ -f /etc/koovela/compose.env ] && . /etc/koovela/compose.env
if [ "$changed" -eq 1 ] && [ -f /var/lib/koovela/images.env ]; then
  (cd /opt/koovela/infra/compose && COMPOSE_FILE=$COMPOSE_FILE docker compose --env-file /var/lib/koovela/images.env up -d --force-recreate 2>/dev/null) || true
fi
