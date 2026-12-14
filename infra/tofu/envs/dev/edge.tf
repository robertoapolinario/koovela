# Borda do dev: túnel e Access próprios. As regras da zona (cabeçalhos, www → apex, rate limit e o
# X-Robots-Tag: noindex de TODO o dev — REQ-FND-035) ficam no módulo cloudflare-edge, aplicado uma vez
# pela raiz de produção, porque a zona koovela.com é única e a Cloudflare aceita um ruleset por fase.
module "tunnel" {
  source           = "../../modules/cloudflare-tunnel"
  account_id       = var.cloudflare_account_id
  zone_id          = var.cloudflare_zone_id
  env              = "dev"
  suffix           = "-dev"
  separate_db_host = false
  workstation      = true
}

module "access" {
  source               = "../../modules/cloudflare-access"
  account_id           = var.cloudflare_account_id
  env                  = "dev"
  suffix               = "-dev"
  separate_db_host     = false
  workstation          = true
  github_org           = var.github_org
  github_client_id     = var.github_oauth_client_id
  github_client_secret = var.github_oauth_client_secret
  admin_allowed_ips    = var.admin_allowed_ips
  allowed_emails       = var.access_allowed_emails
  # A conta da Cloudflare é a mesma da produção; o App Launcher (cadastro do MFA) é criado pelo dev.
  manage_app_launcher = true
}

variable "github_oauth_client_id" { type = string }
# E-mails da equipe no Access quando a conta do GitHub é pessoal (só por TF_VAR, nunca versionado).
variable "access_allowed_emails" {
  type      = list(string)
  default   = []
  sensitive = true
}
variable "github_oauth_client_secret" {
  type      = string
  sensitive = true
}

# Trilha de auditoria (spec 004, T028): selos com bucket lock de 5 anos e exportações apagadas em 24 h.
module "r2_audit" {
  source      = "../../modules/cloudflare-r2-audit"
  account_id  = var.cloudflare_account_id
  environment = "dev"
}

# Imagens públicas do painel no R2, servidas por cdn-dev.koovela.com (spec 005).
module "r2_media" {
  source      = "../../modules/cloudflare-r2-media"
  account_id  = var.cloudflare_account_id
  zone_id     = var.cloudflare_zone_id
  environment = "dev"
  suffix      = "-dev"
}
