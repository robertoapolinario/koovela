# Recriar a dev-ws-01 do zero

**Spec**: 001 (REQ-FND-002, REQ-FND-023, REQ-FND-095; D53, D54) · **Onde**: conta OCI do dev

A `dev-ws-01` é descartável: o código está no GitHub, os documentos privados no `koovela-specs` e nenhum dado
real fica nela. Recriar leva o tempo do cloud-init (≈ 15 min).

## Antes

1. Confirme que não há trabalho sem push: na máquina antiga, `git status` e `git log @{u}..` vazios nos dois
   repositórios (`~/dev/koovela` e `~/dev/koovela-specs`).
2. Confirme que o segredo `tunnel_token_ws` existe no Vault do dev (o `tofu output` da raiz `envs/dev` traz o
   túnel `koovela-dev-ws`).

## Recriar

```sh
cd infra/tofu/envs/dev
tofu apply -replace=module.ws_host.oci_core_instance.this
```

O cloud-init (`infra/host/cloud-init/workstation.yaml`) instala Docker, Node da `.nvmrc`, pnpm, `gh`, `cloudflared`
e o code-server, sincroniza o token do túnel e liga `code-dev.koovela.com` e `ssh-ws-dev.koovela.com`. Copie o
OCID do segredo do túnel para `/etc/koovela/secrets.ocids` (`tunnel_token <ocid>`) se a máquina nova não tiver o
arquivo, e rode `sudo koovela-sync-secrets && sudo systemctl restart koovela-tunnel`.

## Primeiro acesso

1. Pelo VS Code Remote-SSH (`cloudflared access ssh --hostname ssh-ws-dev.koovela.com`) ou por
   https://code-dev.koovela.com, com GitHub e MFA no Access.
2. `gh auth login` e `koovela-ws-setup`: clona os dois repositórios, liga os links do `koovela-specs`
   (`tools/dev/link-specs.sh`), instala as dependências e os hooks (`tools/dev/install-hooks.sh`).
3. `pnpm koovela up` para o ambiente local completo.

## Conferir

- `sh tools/dev/link-specs.sh --check` sem erro e `pnpm spec:lint` verde;
- um commit de teste numa branch descartável passa pelos hooks (commitlint, gitleaks, spec-lint);
- `ss -tlnp` mostra só portas em `127.0.0.1` (nenhuma porta pública; REQ-FND-033).
