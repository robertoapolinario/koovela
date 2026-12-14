# Cloudflare Access (REQ-FND-034): admin, bi e grafana com GitHub + MFA; admin também por lista de IPs.
# O MFA é o independente do Access (mfa_config): o GitHub não repassa o fator ao Access, então a regra
# auth_method = "mfa" nunca seria satisfeita. Quem entra: a organização do GitHub (github_org) ou, quando
# a conta do GitHub é pessoal, a lista de e-mails (allowed_emails, passada por TF_VAR e nunca versionada).
# Token de serviço para o deploy entrar por SSH no túnel.
terraform {
  required_providers {
    cloudflare = { source = "cloudflare/cloudflare", version = "5.29.0" }
  }
}

variable "account_id" { type = string }
variable "env" { type = string }
variable "suffix" { type = string }
variable "github_org" { type = string }
variable "github_client_id" { type = string }
variable "github_client_secret" {
  type      = string
  sensitive = true
}
variable "admin_allowed_ips" { type = list(string) }
variable "allowed_emails" {
  type      = list(string)
  default   = []
  sensitive = true
}
variable "separate_db_host" {
  type    = bool
  default = true
}
# dev-ws-01 (D53): code${suffix} e ssh-ws${suffix} atrás do Access com MFA (REQ-FND-095).
variable "workstation" {
  type    = bool
  default = false
}

resource "cloudflare_zero_trust_access_identity_provider" "github" {
  account_id = var.account_id
  name       = "GitHub (${var.env})"
  type       = "github"
  config = {
    client_id     = var.github_client_id
    client_secret = var.github_client_secret
  }
}

locals {
  staff_include = length(var.allowed_emails) > 0 ? [for e in nonsensitive(var.allowed_emails) : { email = { email = e } }] : [
    { github_organization = { name = var.github_org, identity_provider_id = cloudflare_zero_trust_access_identity_provider.github.id } }
  ]
  # Login só pelo GitHub; o segundo fator é pedido pelo próprio Access.
  staff_require = [{ login_method = { id = cloudflare_zero_trust_access_identity_provider.github.id } }]
  mfa           = { allowed_authenticators = ["totp", "biometrics", "security_key"], session_duration = "12h" }
}

resource "cloudflare_zero_trust_access_policy" "staff_mfa" {
  account_id = var.account_id
  name       = "koovela-${var.env}-staff-mfa"
  decision   = "allow"
  include    = local.staff_include
  require    = local.staff_require
  mfa_config = local.mfa
}

resource "cloudflare_zero_trust_access_policy" "admin_ip" {
  account_id = var.account_id
  name       = "koovela-${var.env}-admin-ip-mfa"
  decision   = "allow"
  include    = local.staff_include
  require = concat(
    local.staff_require,
    [for ip in var.admin_allowed_ips : { ip = { ip = ip } }],
  )
  mfa_config = local.mfa
}

resource "cloudflare_zero_trust_access_service_token" "deploy" {
  account_id = var.account_id
  name       = "koovela-${var.env}-deploy"
  duration   = "8760h"
}

resource "cloudflare_zero_trust_access_policy" "deploy" {
  account_id = var.account_id
  name       = "koovela-${var.env}-deploy-token"
  decision   = "non_identity"
  include    = [{ service_token = { token_id = cloudflare_zero_trust_access_service_token.deploy.id } }]
}

locals {
  apps = merge(
    {
      admin = { domain = "admin${var.suffix}.koovela.com", policy = cloudflare_zero_trust_access_policy.admin_ip.id }
      bi    = { domain = "bi${var.suffix}.koovela.com", policy = cloudflare_zero_trust_access_policy.staff_mfa.id }
    },
    var.separate_db_host ? {
      grafana = { domain = "grafana${var.suffix}.koovela.com", policy = cloudflare_zero_trust_access_policy.staff_mfa.id }
      ssh_db  = { domain = "ssh-db${var.suffix}.koovela.com", policy = cloudflare_zero_trust_access_policy.staff_mfa.id }
    } : {},
    var.workstation ? {
      code   = { domain = "code${var.suffix}.koovela.com", policy = cloudflare_zero_trust_access_policy.staff_mfa.id }
      ssh_ws = { domain = "ssh-ws${var.suffix}.koovela.com", policy = cloudflare_zero_trust_access_policy.staff_mfa.id }
    } : {},
  )
}

resource "cloudflare_zero_trust_access_application" "this" {
  for_each                  = local.apps
  account_id                = var.account_id
  name                      = "koovela-${var.env}-${each.key}"
  domain                    = each.value.domain
  type                      = "self_hosted"
  session_duration          = "12h"
  app_launcher_visible      = true
  auto_redirect_to_identity = true
  allowed_idps              = [cloudflare_zero_trust_access_identity_provider.github.id]
  policies                  = [{ id = each.value.policy, precedence = 1 }]
}

# SSH do host de aplicação: equipe (MFA) ou o token de serviço do deploy.
resource "cloudflare_zero_trust_access_application" "ssh_app" {
  account_id       = var.account_id
  name             = "koovela-${var.env}-ssh-app"
  domain           = "ssh-app${var.suffix}.koovela.com"
  type             = "self_hosted"
  session_duration = "1h"
  allowed_idps     = [cloudflare_zero_trust_access_identity_provider.github.id]
  policies = [
    { id = cloudflare_zero_trust_access_policy.deploy.id, precedence = 1 },
    { id = cloudflare_zero_trust_access_policy.staff_mfa.id, precedence = 2 },
  ]
}

# App Launcher: é por onde a equipe cadastra o segundo fator do MFA independente (TOTP, biometria ou
# chave), e fica isento do MFA para permitir o primeiro cadastro. Existe um só por conta da Cloudflare:
# só o ambiente que liga manage_app_launcher o cria.
variable "manage_app_launcher" {
  type    = bool
  default = false
}

resource "cloudflare_zero_trust_access_policy" "staff_launcher" {
  count      = var.manage_app_launcher ? 1 : 0
  account_id = var.account_id
  name       = "koovela-${var.env}-staff-launcher"
  decision   = "allow"
  include    = local.staff_include
  require    = local.staff_require
}

resource "cloudflare_zero_trust_access_application" "app_launcher" {
  count            = var.manage_app_launcher ? 1 : 0
  account_id       = var.account_id
  type             = "app_launcher"
  session_duration = "12h"
  allowed_idps     = [cloudflare_zero_trust_access_identity_provider.github.id]
  policies         = [{ id = cloudflare_zero_trust_access_policy.staff_launcher[0].id, precedence = 1 }]
}

# AUD de cada aplicação do Access (o gateway valida o JWT do admin com ele).
output "app_aud" { value = { for k, a in cloudflare_zero_trust_access_application.this : k => a.aud } }

output "deploy_client_id" { value = cloudflare_zero_trust_access_service_token.deploy.client_id }
output "deploy_client_secret" {
  value     = cloudflare_zero_trust_access_service_token.deploy.client_secret
  sensitive = true
}
