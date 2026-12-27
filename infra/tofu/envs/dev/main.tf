# Ambiente dev (Desenvolvimento/Homologação) — conta OCI própria (REQ-FND-023, D53). Estado no Object Storage desta conta
# (endpoint compatível com S3). Credenciais só por variáveis de ambiente, nunca em arquivo versionado.
terraform {
  required_version = ">= 1.12.0"
  required_providers {
    oci        = { source = "oracle/oci", version = "9.15.0" }
    cloudflare = { source = "cloudflare/cloudflare", version = "5.29.0" }
  }
  backend "s3" {
    bucket                      = "koovela-tofu-state-dev"
    key                         = "dev/terraform.tfstate"
    region                      = "sa-saopaulo-1"
    use_path_style              = true
    skip_region_validation      = true
    skip_credentials_validation = true
    skip_requesting_account_id  = true
    skip_metadata_api_check     = true
    skip_s3_checksum            = true
    # endpoints.s3 = "https://<namespace>.compat.objectstorage.sa-saopaulo-1.oraclecloud.com" via -backend-config
  }
}

provider "oci" {
  region = var.region
}

provider "cloudflare" {}

variable "region" {
  type    = string
  default = "sa-saopaulo-1"
}
variable "compartment_id" { type = string }
variable "availability_domain" { type = string }
variable "ssh_public_keys" { type = list(string) }
variable "cloudflare_zone_id" { type = string }
variable "cloudflare_account_id" { type = string }
variable "admin_allowed_ips" {
  type    = list(string)
  default = []
}
variable "github_org" { type = string }

# Tamanho dos hosts (D53: 2 OCPU + 12 GB cada, conta paga dentro das horas gratuitas do A1).
variable "ws_ocpus" {
  type    = number
  default = 2
}
variable "ws_memory_gb" {
  type    = number
  default = 12
}
variable "ws_boot_volume_gb" {
  type    = number
  default = 100
}
variable "hml_ocpus" {
  type    = number
  default = 2
}
variable "hml_memory_gb" {
  type    = number
  default = 12
}
variable "hml_boot_volume_gb" {
  type    = number
  default = 100
}

locals {
  env      = "dev"
  ws_name  = "dev-ws-01"
  hml_name = "dev-hml-01"
  # Domínios que o core e os workers carregam (runtimes/core/src/registry.ts).
  domains = "platform,tenancy,identity,backoffice,catalog,workforce,scheduling,notification,payments,engagement"
}

check "boot_volume_total" {
  assert {
    condition     = var.ws_boot_volume_gb + var.hml_boot_volume_gb <= 200
    error_message = "Os dois hosts do dev somam no máximo 200 GB de boot volume (cota gratuita)."
  }
}

module "network" {
  source         = "../../modules/network"
  compartment_id = var.compartment_id
  name           = "koovela-${local.env}"
}

module "object_storage" {
  source         = "../../modules/object-storage"
  compartment_id = var.compartment_id
  name           = "koovela-${local.env}"
}

module "vault" {
  source         = "../../modules/vault"
  compartment_id = var.compartment_id
  name           = "koovela-${local.env}"
  secret_names = toset([
    "mysql_root_password", "mysql_migrator_password", "mysql_password_platform", "mysql_password_gateway",
    "mysql_password_tenancy", "tenancy_service_token",
    "redis_password", "rabbitmq_password", "rabbitmq_url", "redis_url", "sentry_dsn",
    "grafana_cloud_otlp_auth", "smtp_password", "ntfy_token", "github_runner_token",
    "tunnel_token_app", "tunnel_token_ws", "restic_password", "r2_access_key_id", "r2_secret_access_key",
    "oci_s3_access_key_id", "oci_s3_secret_access_key", "mysql_exporter_cnf", "alertmanager_webhook_token", "ntfy_url",
    # Domínios além do platform/gateway/tenancy (identity, backoffice, catálogo, equipe, agenda, notificação).
    "mysql_password_identity", "mysql_password_backoffice", "mysql_password_catalog",
    "mysql_password_workforce", "mysql_password_scheduling", "mysql_password_notification",
    # Pagamentos com o provedor simulado, só com dados sintéticos (D63).
    "mysql_password_payments", "payments_service_token", "psp_webhook_secret",
    # Avaliações (spec 016, engagement).
    "mysql_password_engagement", "engagement_service_token",
    "gateway_service_token", "identity_service_token", "catalog_service_token",
    "workforce_service_token", "scheduling_service_token", "crypto_kek_ref", "hmac_key_phone",
    "hmac_key_email", "hmac_key_cpf", "hmac_key_otp", "jwt_signing_key_ref", "turnstile_secret",
    "sms_webhook_secret", "resend_api_key", "audit_seal_key_id", "audit_seal_secret",
    "media_s3_key_id", "media_s3_secret", "cloudflare_purge_token",
  ])
}

# dev-ws-01: estação de desenvolvimento, sem IP público; acesso só pelo túnel (code-dev e ssh-ws-dev).
module "ws_host" {
  source              = "../../modules/compute"
  compartment_id      = var.compartment_id
  availability_domain = var.availability_domain
  name                = local.ws_name
  subnet_id           = module.network.app_subnet_id
  ocpus               = var.ws_ocpus
  memory_gb           = var.ws_memory_gb
  boot_volume_gb      = var.ws_boot_volume_gb
  ssh_public_keys     = var.ssh_public_keys
  user_data = templatefile("${path.module}/../../../host/cloud-init/workstation.yaml", {
    secrets_ocids = "tunnel_token ${module.vault.secret_ids["tunnel_token_ws"]}"
  })
}

# dev-hml-01: homologação com os serviços do host de aplicação e do host de dados juntos (plan da 001,
# emenda 2026-12) e o runner self-hosted do GitHub (REQ-FND-096). A porta 3306 não sai do host.
module "hml_host" {
  source              = "../../modules/compute"
  compartment_id      = var.compartment_id
  availability_domain = var.availability_domain
  name                = local.hml_name
  subnet_id           = module.network.data_subnet_id
  ocpus               = var.hml_ocpus
  memory_gb           = var.hml_memory_gb
  boot_volume_gb      = var.hml_boot_volume_gb
  ssh_public_keys     = var.ssh_public_keys
  user_data = templatefile("${path.module}/../../../host/cloud-init/hml.yaml", {
    secrets_ocids = join("\n", [
      for k, id in module.vault.secret_ids : "${k == "tunnel_token_app" ? "tunnel_token" : k} ${id}" if k != "tunnel_token_ws"
    ])
    # Configuração não secreta do host (data.env): o PRIVATE_IP é acrescentado no boot pelos metadados.
    data_env = join("\n", [
      "KOOVELA_ENV=${local.env}",
      "OCI_S3_ENDPOINT=https://${module.object_storage.namespace}.compat.objectstorage.${var.region}.oraclecloud.com",
      "OCI_BUCKET=${module.object_storage.backup_bucket}",
      "R2_ENDPOINT=https://${var.cloudflare_account_id}.r2.cloudflarestorage.com",
      "R2_BUCKET=${cloudflare_r2_bucket.backup.name}",
      "GRAFANA_CLOUD_OTLP_ENDPOINT=${var.grafana_cloud_otlp_endpoint}",
    ])
    # Configuração não secreta dos processos (app.env, esquema em packages/platform/config); os
    # segredos chegam como Docker secrets. O PRIVATE_IP também é acrescentado no boot.
    app_env = join("\n", concat([
      "KOOVELA_ENV=${local.env}",
      "MYSQL_HOST=mysql",
      "OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318",
      "AUDIT_SEAL_ENDPOINT=https://${var.cloudflare_account_id}.r2.cloudflarestorage.com",
      "AUDIT_SEAL_BUCKET=koovela-audit-seals-${local.env}",
      "AUDIT_EXPORT_BUCKET=koovela-audit-exports-${local.env}",
      "MEDIA_S3_ENDPOINT=https://${var.cloudflare_account_id}.r2.cloudflarestorage.com",
      "MEDIA_BUCKET=${module.r2_media.bucket}",
      "CDN_BASE_URL=${module.r2_media.cdn_base_url}",
      "CLOUDFLARE_ZONE_ID=${var.cloudflare_zone_id}",
      # Todos os domínios no core e nos workers (D44); o koovela-deploy lê CORE_DOMAINS/WORKER_DOMAINS daqui.
      "CORE_DOMAINS=${local.domains}",
      "WORKER_DOMAINS=${local.domains}",
      "EMAIL_PROVIDER=resend",
      "SMS_PRIMARY=fake",
      "MANAGE_LINK_BASE_URL=https://dev.koovela.com/a",
      "CORS_ALLOWED_ORIGINS=https://dev.koovela.com,https://app-dev.koovela.com,https://painel-dev.koovela.com,https://admin-dev.koovela.com",
      "CF_ACCESS_TEAM_DOMAIN=${var.cf_access_team_domain}",
      "CF_ACCESS_ADMIN_AUD=${module.access.app_aud["admin"]}",
      ], [
      # Usuário de banco por domínio (REQ-FND-028); a senha vem do Docker secret mysql_password_<domínio>.
      for d in concat(["gateway"], split(",", local.domains)) :
      "MYSQL_USER_${upper(d)}=svc_${d}"
    ]))
  })
}

# Cópia externa e obrigatória dos backups do dev (restic no R2, REQ-FND-050/051).
resource "cloudflare_r2_bucket" "backup" {
  account_id = var.cloudflare_account_id
  name       = "koovela-${local.env}-backup"
}

# Endpoint OTLP do Grafana Cloud (a credencial fica no segredo grafana_cloud_otlp_auth do Vault).
# Domínio do time no Cloudflare Access (Zero Trust): o gateway confere o JWT do Access no admin.
variable "cf_access_team_domain" {
  type    = string
  default = "cool-bread-7be1.cloudflareaccess.com"
}

variable "grafana_cloud_otlp_endpoint" {
  type    = string
  default = "https://otlp-gateway-prod-sa-east-1.grafana.net/otlp"
}

# Os hosts leem os segredos do Vault por instance principal (koovela-sync-secrets): só leitura dos
# bundles, só neste compartimento e só para as instâncias dele (REQ-FND-081).
resource "oci_identity_dynamic_group" "hosts" {
  compartment_id = var.compartment_id
  name           = "koovela-${local.env}-hosts"
  description    = "Instâncias do ambiente ${local.env}"
  matching_rule  = "ALL {instance.compartment.id = '${var.compartment_id}'}"
}

resource "oci_identity_policy" "hosts_secrets" {
  compartment_id = var.compartment_id
  name           = "koovela-${local.env}-hosts-secrets"
  description    = "Leitura dos segredos do Vault pelas instâncias do ambiente ${local.env}"
  statements     = ["Allow dynamic-group ${oci_identity_dynamic_group.hosts.name} to read secret-bundles in ${startswith(var.compartment_id, "ocid1.tenancy.") ? "tenancy" : "compartment id ${var.compartment_id}"}"]
}

output "ws_private_ip" { value = module.ws_host.private_ip }
output "hml_private_ip" { value = module.hml_host.private_ip }
