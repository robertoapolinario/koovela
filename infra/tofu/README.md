# OpenTofu

`modules/` (network, compute, vault, object-storage, cloudflare-*) e `envs/{dev,production}`, cada um na
sua conta OCI (REQ-FND-023). O estado fica no Object Storage da própria conta, pelo endpoint compatível com S3.

```sh
cd infra/tofu/envs/dev
export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...   # Customer Secret Key da conta OCI (estado)
export TF_VAR_compartment_id=... TF_VAR_availability_domain=... CLOUDFLARE_API_TOKEN=...
tofu init -backend-config="endpoints={s3=\"https://<namespace>.compat.objectstorage.sa-saopaulo-1.oraclecloud.com\"}"
tofu plan
```

O bucket `koovela-tofu-state-<env>` é criado uma única vez à mão (ovo e galinha), com versionamento ligado.

## Access: MFA independente

As políticas da equipe usam o MFA do próprio Access (`mfa_config`), porque o GitHub não repassa o
segundo fator. A organização do Access precisa permitir MFA uma única vez por conta Cloudflare
(Zero Trust → Access settings → "Allow multi-factor authentication", com TOTP, biometria e chave de
segurança). Sem isso a API recusa as políticas com "organization must have at least one allowed
authenticator configured". Na conta atual isso foi feito em 2026-12-14.

Quando a conta do GitHub é pessoal (sem organização), a lista de e-mails entra só por variável:
`export TF_VAR_access_allowed_emails='["..."]'`.
