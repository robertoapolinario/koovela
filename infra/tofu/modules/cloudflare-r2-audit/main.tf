# Armazenamento da trilha de auditoria fora do banco e fora da OCI (spec 004, T026/T028/T046; REQ-AUD-012/025):
#   - selos diários com bucket lock de 5 anos (ninguém apaga nem sobrescreve; ver docs/ops/decisions/r2-bucket-lock.md);
#   - exportações da trilha num bucket separado, apagadas pelo ciclo de vida em 24 h.
terraform {
  required_providers {
    cloudflare = { source = "cloudflare/cloudflare", version = "5.29.0" }
  }
}

variable "account_id" { type = string }
variable "environment" { type = string }

locals {
  five_years_seconds = 5 * 365 * 24 * 3600
}

resource "cloudflare_r2_bucket" "seals" {
  account_id = var.account_id
  name       = "koovela-audit-seals-${var.environment}"
}

resource "cloudflare_r2_bucket_lock" "seals" {
  account_id  = var.account_id
  bucket_name = cloudflare_r2_bucket.seals.name
  rules = [{
    id        = "selos-5-anos"
    enabled   = true
    condition = { type = "Age", max_age_seconds = local.five_years_seconds }
  }]
}

resource "cloudflare_r2_bucket" "exports" {
  account_id = var.account_id
  name       = "koovela-audit-exports-${var.environment}"
}

resource "cloudflare_r2_bucket_lifecycle" "exports" {
  account_id  = var.account_id
  bucket_name = cloudflare_r2_bucket.exports.name
  rules = [{
    id         = "apaga-em-24h"
    enabled    = true
    conditions = { prefix = "" }
    delete_objects_transition = {
      condition = { type = "Age", max_age = 86400 }
    }
  }]
}

output "seals_bucket" { value = cloudflare_r2_bucket.seals.name }
output "exports_bucket" { value = cloudflare_r2_bucket.exports.name }
