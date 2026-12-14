# Imagens públicas enviadas pelo painel (spec 005, research R5/R10; CONST 3: cdn.koovela.com e cdn-dev):
# bucket R2 servido pelo domínio próprio da CDN. A chave S3 de escrita (só neste bucket) e o token de
# purge são criados no painel da Cloudflare e guardados no Vault (media_s3_key_id, media_s3_secret,
# cloudflare_purge_token); nada disso passa pelo repositório.
terraform {
  required_providers {
    cloudflare = { source = "cloudflare/cloudflare", version = "5.29.0" }
  }
}

variable "account_id" { type = string }
variable "zone_id" { type = string }
variable "environment" { type = string }
variable "suffix" {
  type        = string
  description = "Sufixo do endereço do ambiente (\"\" na produção, \"-dev\" no dev)"
}

resource "cloudflare_r2_bucket" "media" {
  account_id = var.account_id
  name       = "koovela-media-${var.environment}"
}

resource "cloudflare_r2_custom_domain" "cdn" {
  account_id  = var.account_id
  zone_id     = var.zone_id
  bucket_name = cloudflare_r2_bucket.media.name
  domain      = "cdn${var.suffix}.koovela.com"
  enabled     = true
  min_tls     = "1.2"
}

output "bucket" { value = cloudflare_r2_bucket.media.name }
output "cdn_base_url" { value = "https://${cloudflare_r2_custom_domain.cdn.domain}" }
