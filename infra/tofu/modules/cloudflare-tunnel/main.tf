# Cloudflare Tunnel: única entrada da OCI (REQ-FND-033). Nenhuma porta aberta nos hosts.
terraform {
  required_providers {
    cloudflare = { source = "cloudflare/cloudflare", version = "5.29.0" }
  }
}

variable "account_id" { type = string }
variable "zone_id" { type = string }
variable "env" { type = string }
variable "suffix" { type = string }
# Produção tem host de dados próprio (grafana e SSH por túnel separado). No dev, a dev-hml-01 junta os dois.
variable "separate_db_host" {
  type    = bool
  default = true
}
# Estação de desenvolvimento (dev-ws-01, D53): editor em code${suffix} e SSH, ambos atrás do Access.
variable "workstation" {
  type    = bool
  default = false
}

locals {
  apex = var.env == "production" ? "koovela.com" : "${var.env}.koovela.com"
  routes = {
    apex   = local.apex
    app    = "app${var.suffix}.koovela.com"
    painel = "painel${var.suffix}.koovela.com"
    api    = "api${var.suffix}.koovela.com"
    admin  = "admin${var.suffix}.koovela.com"
    bi     = "bi${var.suffix}.koovela.com"
  }
}

resource "cloudflare_zero_trust_tunnel_cloudflared" "app" {
  account_id = var.account_id
  name       = "koovela-${var.env}-app"
  config_src = "cloudflare"
}

resource "cloudflare_zero_trust_tunnel_cloudflared_config" "app" {
  account_id = var.account_id
  tunnel_id  = cloudflare_zero_trust_tunnel_cloudflared.app.id
  config = {
    ingress = concat(
      [for name, host in local.routes : { hostname = host, service = "http://localhost:8000" }],
      [
        { hostname = "ssh-app${var.suffix}.koovela.com", service = "ssh://localhost:22" },
        { service = "http_status:404" },
      ],
    )
  }
}

resource "cloudflare_zero_trust_tunnel_cloudflared" "db" {
  count      = var.separate_db_host ? 1 : 0
  account_id = var.account_id
  name       = "koovela-${var.env}-db"
  config_src = "cloudflare"
}

resource "cloudflare_zero_trust_tunnel_cloudflared_config" "db" {
  count      = var.separate_db_host ? 1 : 0
  account_id = var.account_id
  tunnel_id  = cloudflare_zero_trust_tunnel_cloudflared.db[0].id
  config = {
    ingress = [
      { hostname = "grafana${var.suffix}.koovela.com", service = "http://localhost:3000" },
      { hostname = "ssh-db${var.suffix}.koovela.com", service = "ssh://localhost:22" },
      { service = "http_status:404" },
    ]
  }
}

resource "cloudflare_dns_record" "app" {
  for_each = merge(local.routes, { ssh = "ssh-app${var.suffix}.koovela.com" })
  zone_id  = var.zone_id
  name     = each.value
  type     = "CNAME"
  content  = "${cloudflare_zero_trust_tunnel_cloudflared.app.id}.cfargotunnel.com"
  proxied  = true
  ttl      = 1
}

resource "cloudflare_dns_record" "db" {
  for_each = var.separate_db_host ? { grafana = "grafana${var.suffix}.koovela.com", ssh = "ssh-db${var.suffix}.koovela.com" } : {}
  zone_id  = var.zone_id
  name     = each.value
  type     = "CNAME"
  content  = "${cloudflare_zero_trust_tunnel_cloudflared.db[0].id}.cfargotunnel.com"
  proxied  = true
  ttl      = 1
}

output "app_tunnel_id" { value = cloudflare_zero_trust_tunnel_cloudflared.app.id }
output "db_tunnel_id" { value = try(cloudflare_zero_trust_tunnel_cloudflared.db[0].id, null) }

# Endereços antigos do túnel de dados, antes do count (sem recriar nada em produção).
moved {
  from = cloudflare_zero_trust_tunnel_cloudflared.db
  to   = cloudflare_zero_trust_tunnel_cloudflared.db[0]
}
moved {
  from = cloudflare_zero_trust_tunnel_cloudflared_config.db
  to   = cloudflare_zero_trust_tunnel_cloudflared_config.db[0]
}

# Túnel da dev-ws-01: só editor e SSH; nenhuma porta de banco (REQ-FND-023, CONST 4.1).
locals {
  ws_routes = var.workstation ? { code = "code${var.suffix}.koovela.com", ssh = "ssh-ws${var.suffix}.koovela.com" } : {}
}

resource "cloudflare_zero_trust_tunnel_cloudflared" "ws" {
  count      = var.workstation ? 1 : 0
  account_id = var.account_id
  name       = "koovela-${var.env}-ws"
  config_src = "cloudflare"
}

resource "cloudflare_zero_trust_tunnel_cloudflared_config" "ws" {
  count      = var.workstation ? 1 : 0
  account_id = var.account_id
  tunnel_id  = cloudflare_zero_trust_tunnel_cloudflared.ws[0].id
  config = {
    ingress = [
      { hostname = local.ws_routes.code, service = "http://localhost:8080" },
      { hostname = local.ws_routes.ssh, service = "ssh://localhost:22" },
      { service = "http_status:404" },
    ]
  }
}

resource "cloudflare_dns_record" "ws" {
  for_each = local.ws_routes
  zone_id  = var.zone_id
  name     = each.value
  type     = "CNAME"
  content  = "${cloudflare_zero_trust_tunnel_cloudflared.ws[0].id}.cfargotunnel.com"
  proxied  = true
  ttl      = 1
}

output "ws_tunnel_id" { value = try(cloudflare_zero_trust_tunnel_cloudflared.ws[0].id, null) }
