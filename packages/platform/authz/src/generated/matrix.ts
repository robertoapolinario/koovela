// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import type { Matrix } from '../matrix.ts';

export const MATRIX_VERSION = 1;

export const matrix: Matrix = {
  "version": 1,
  "roles": [
    "consumer",
    "professional",
    "receptionist",
    "manager",
    "owner",
    "support",
    "finance_ops",
    "growth",
    "sre",
    "staff_no_tenant"
  ],
  "grantable": [
    "manager.billing.view",
    "manager.loyalty.configure",
    "manager.care_note.read"
  ],
  "actions": {
    "public.health.read": {
      "spec": "001",
      "scope": "public",
      "description": "Saúde da API",
      "cells": {}
    },
    "internal.tenancy.provision": {
      "spec": "002",
      "scope": "internal",
      "audit_category": "management",
      "description": "Provisionar schema de tenant (credencial de serviço)",
      "cells": {}
    },
    "internal.tenancy.status": {
      "spec": "002",
      "scope": "internal",
      "description": "Estado do tenant",
      "cells": {}
    },
    "internal.tenancy.transition": {
      "spec": "002",
      "scope": "internal",
      "audit_category": "management",
      "description": "Transição de estado do tenant",
      "cells": {}
    },
    "ops.tenancy.list": {
      "spec": "002",
      "scope": "platform",
      "description": "Tela G03 — tenants",
      "cells": {
        "sre": "allow"
      }
    },
    "ops.tenancy.action": {
      "spec": "002",
      "scope": "platform",
      "audit_category": "management",
      "justification_required": true,
      "sensitive": true,
      "description": "Tela G03 — reprocessar, reverter e suspender",
      "cells": {
        "sre": "allow"
      }
    },
    "ops.tenancy.migration_runs": {
      "spec": "002",
      "scope": "platform",
      "description": "Tela G03 — execuções de migração",
      "cells": {
        "sre": "allow"
      }
    },
    "tenant.schema.provision": {
      "spec": "002",
      "scope": "platform",
      "audit_category": "management",
      "description": "DF 7 — Provisionar schema",
      "cells": {
        "sre": "allow"
      }
    },
    "public.otp.request": {
      "spec": "003",
      "scope": "public",
      "cells": {}
    },
    "public.otp.verify": {
      "spec": "003",
      "scope": "public",
      "cells": {}
    },
    "public.otp.delivery": {
      "spec": "003",
      "scope": "public",
      "cells": {}
    },
    "public.email.confirm": {
      "spec": "003",
      "scope": "public",
      "cells": {}
    },
    "public.staff.login": {
      "spec": "003",
      "scope": "public",
      "cells": {}
    },
    "public.staff.mfa": {
      "spec": "003",
      "scope": "public",
      "cells": {}
    },
    "public.passkey.options": {
      "spec": "003",
      "scope": "public",
      "cells": {}
    },
    "public.passkey.verify": {
      "spec": "003",
      "scope": "public",
      "cells": {}
    },
    "public.invitation.accept": {
      "spec": "003",
      "scope": "public",
      "cells": {}
    },
    "public.staff.activate": {
      "spec": "003",
      "scope": "public",
      "cells": {}
    },
    "public.staff.signup": {
      "spec": "003",
      "scope": "public",
      "description": "Cadastro de conta de equipe pela própria pessoa (REQ-IDN-082)",
      "cells": {}
    },
    "public.staff.signup_confirm": {
      "spec": "003",
      "scope": "public",
      "description": "Confirmação do e-mail do cadastro (REQ-IDN-082)",
      "cells": {}
    },
    "session.refresh": {
      "spec": "003",
      "scope": "public",
      "cells": {}
    },
    "webhook.sms.delivery": {
      "spec": "003",
      "scope": "public",
      "description": "Autenticado pelo segredo do webhook",
      "cells": {}
    },
    "internal.identity.jwks": {
      "spec": "003",
      "scope": "internal",
      "cells": {}
    },
    "internal.identity.authz_context": {
      "spec": "003",
      "scope": "internal",
      "cells": {}
    },
    "internal.identity.privileged_action": {
      "spec": "003",
      "scope": "internal",
      "cells": {}
    },
    "internal.identity.platform_admin_bootstrap": {
      "spec": "003",
      "scope": "internal",
      "audit_category": "management",
      "description": "Primeiro SRE (CLI)",
      "cells": {}
    },
    "internal.identity.owner_invite": {
      "spec": "003",
      "scope": "internal",
      "audit_category": "management",
      "description": "Primeiro Proprietário (CLI do SRE)",
      "cells": {}
    },
    "internal.identity.tenant_owner_grant": {
      "spec": "003",
      "scope": "internal",
      "audit_category": "management",
      "description": "Proprietário direto pelo onboarding da 005 (REQ-IDN-084)",
      "cells": {}
    },
    "internal.identity.consumer.pre_register": {
      "spec": "003",
      "scope": "internal",
      "description": "Pré-cadastro pela equipe (spec 009)",
      "cells": {}
    },
    "consumer.profile.read": {
      "spec": "003",
      "scope": "self",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.profile.update": {
      "spec": "003",
      "scope": "self",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.account.delete": {
      "spec": "003",
      "scope": "self",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.phone.change": {
      "spec": "003",
      "scope": "self",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "self.sessions.list": {
      "spec": "003",
      "scope": "self",
      "cells": {
        "consumer": "allow_scoped",
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow_scoped",
        "support": "allow_scoped",
        "finance_ops": "allow_scoped",
        "growth": "allow_scoped",
        "sre": "allow_scoped",
        "staff_no_tenant": "allow_scoped"
      }
    },
    "self.sessions.revoke": {
      "spec": "003",
      "scope": "self",
      "cells": {
        "consumer": "allow_scoped",
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow_scoped",
        "support": "allow_scoped",
        "finance_ops": "allow_scoped",
        "growth": "allow_scoped",
        "sre": "allow_scoped",
        "staff_no_tenant": "allow_scoped"
      }
    },
    "session.step_up": {
      "spec": "003",
      "scope": "self",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow_scoped",
        "support": "allow_scoped",
        "finance_ops": "allow_scoped",
        "growth": "allow_scoped",
        "sre": "allow_scoped"
      }
    },
    "session.switch_tenant": {
      "spec": "003",
      "scope": "self",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow_scoped",
        "staff_no_tenant": "allow_scoped"
      }
    },
    "team.view": {
      "spec": "003",
      "scope": "network",
      "description": "Lista da equipe e convites",
      "cells": {
        "owner": "allow"
      }
    },
    "team.invite": {
      "spec": "003",
      "scope": "network",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "cells": {
        "owner": "allow"
      }
    },
    "team.update_role": {
      "spec": "003",
      "scope": "network",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "cells": {
        "owner": "allow"
      }
    },
    "team.remove": {
      "spec": "003",
      "scope": "network",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "cells": {
        "owner": "allow"
      }
    },
    "team.revoke_sessions": {
      "spec": "003",
      "scope": "network",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "cells": {
        "owner": "allow"
      }
    },
    "platform_admin.list": {
      "spec": "003",
      "scope": "platform",
      "cells": {
        "sre": "allow"
      }
    },
    "platform_admin.me": {
      "spec": "003",
      "scope": "self",
      "description": "Perfil da conta em uso (menu do back-office)",
      "cells": {
        "support": "allow_scoped",
        "finance_ops": "allow_scoped",
        "growth": "allow_scoped",
        "sre": "allow_scoped"
      }
    },
    "platform_admin.create": {
      "spec": "003",
      "scope": "platform",
      "audit_category": "management",
      "sensitive": true,
      "cells": {
        "sre": "allow"
      }
    },
    "platform_admin.deactivate": {
      "spec": "003",
      "scope": "platform",
      "audit_category": "management",
      "sensitive": true,
      "cells": {
        "sre": "allow"
      }
    },
    "staff.mfa.reset": {
      "spec": "003",
      "scope": "platform",
      "audit_category": "management",
      "justification_required": true,
      "sensitive": true,
      "description": "Recuperar o segundo fator sem os códigos (REQ-IDN-027)",
      "cells": {
        "support": "allow",
        "sre": "allow"
      }
    },
    "support_session.open": {
      "spec": "003",
      "scope": "platform",
      "audit_category": "support",
      "justification_required": true,
      "sensitive": true,
      "description": "DF 7 — Impersonar tenant (G05: confirmar com segundo fator)",
      "cells": {
        "support": "allow",
        "sre": "allow"
      }
    },
    "support_session.end_by_agent": {
      "spec": "003",
      "scope": "platform",
      "audit_category": "support",
      "cells": {
        "support": "allow",
        "sre": "allow"
      }
    },
    "support_session.banner": {
      "spec": "003",
      "scope": "network",
      "description": "Aviso de sessão de suporte ativa no painel",
      "cells": {
        "professional": "allow",
        "receptionist": "allow",
        "manager": "allow",
        "owner": "allow"
      }
    },
    "support_session.list_for_tenant": {
      "spec": "003",
      "scope": "network",
      "cells": {
        "owner": "allow"
      }
    },
    "support_session.end_by_tenant": {
      "spec": "003",
      "scope": "network",
      "audit_category": "tenant_admin",
      "cells": {
        "owner": "allow"
      }
    },
    "appointment.create": {
      "spec": "009",
      "scope": "branch",
      "description": "DF 7 — Agendar",
      "cells": {
        "consumer": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "schedule.own.view": {
      "spec": "008",
      "scope": "self",
      "description": "DF 7 — Ver própria agenda",
      "cells": {
        "consumer": "allow_scoped",
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow_scoped",
        "support": "allow_in_support_session"
      }
    },
    "schedule.others.view": {
      "spec": "008",
      "scope": "branch",
      "description": "DF 7 — Ver agenda de terceiros (filial para Recepção e Gerente, rede para o Proprietário)",
      "cells": {
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "appointment.cancel": {
      "spec": "009",
      "scope": "branch",
      "description": "DF 7 — Cancelar e remarcar (o próprio para consumidor e colaborador)",
      "cells": {
        "consumer": "allow_scoped",
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "care_note.read": {
      "spec": "020",
      "scope": "self",
      "audit_category": "tenant_admin",
      "description": "DF 7 — Ver anotação de atendimento (PEN-10 resolvida pela REQ-IDN-054)",
      "cells": {
        "consumer": "allow_scoped",
        "professional": "allow_scoped",
        "receptionist": "deny",
        "manager": {
          "allow_if_granted": "manager.care_note.read"
        },
        "owner": "allow",
        "support": "deny",
        "sre": "deny"
      }
    },
    "catalog.service.manage": {
      "spec": "006",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "DF 7 — Cadastrar serviço e preço",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "billing.branch_revenue.view": {
      "spec": "018",
      "scope": "branch",
      "description": "DF 7 — Ver faturamento da filial (PEN-03 resolvida pela REQ-IDN-053)",
      "cells": {
        "manager": {
          "allow_if_granted": "manager.billing.view"
        },
        "owner": "allow",
        "finance_ops": "allow"
      }
    },
    "billing.network_revenue.view": {
      "spec": "018",
      "scope": "network",
      "description": "DF 7 — Ver faturamento da rede",
      "cells": {
        "owner": "allow",
        "finance_ops": "allow"
      }
    },
    "commission.view": {
      "spec": "007",
      "scope": "branch",
      "description": "DF 7 — Ver comissão (leitura própria para o colaborador)",
      "cells": {
        "professional": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "finance_ops": "allow"
      }
    },
    "commission.manage": {
      "spec": "007",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "DF 7 — Alterar comissão",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow",
        "finance_ops": "allow"
      }
    },
    "nfse.issue": {
      "spec": "017",
      "scope": "branch",
      "audit_category": "financial",
      "sensitive": true,
      "description": "DF 7 — Emitir NFS-e",
      "cells": {
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "finance_ops": "allow"
      }
    },
    "loyalty.configure": {
      "spec": "015",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "DF 7 — Configurar fidelidade (PEN-03 resolvida pela REQ-IDN-053)",
      "cells": {
        "manager": {
          "allow_if_granted": "manager.loyalty.configure"
        },
        "owner": "allow"
      }
    },
    "discount.grant": {
      "spec": "009",
      "scope": "branch",
      "audit_category": "financial",
      "sensitive": true,
      "description": "DF 7 — Conceder desconto (limite do Gerente na spec 009)",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow",
        "finance_ops": "allow"
      }
    },
    "review.reply": {
      "spec": "016",
      "scope": "branch",
      "description": "DF 7 — Responder avaliação (a própria para o colaborador)",
      "cells": {
        "professional": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "payout.recipient.manage": {
      "spec": "012",
      "scope": "network",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Dados bancários e de recebedor (proibido em sessão de suporte, REQ-IDN-063)",
      "cells": {
        "owner": "allow"
      }
    },
    "payment.refund": {
      "spec": "012",
      "scope": "branch",
      "audit_category": "financial",
      "justification_required": true,
      "sensitive": true,
      "description": "Estorno (proibido em sessão de suporte, REQ-IDN-063)",
      "cells": {
        "owner": "allow",
        "finance_ops": "allow"
      }
    },
    "onboarding.start": {
      "spec": "005",
      "scope": "self",
      "description": "Cria o Cliente e o negócio no onboarding (conta de equipe sem tenant; REQ-IDN-083)",
      "cells": {
        "staff_no_tenant": "allow_scoped"
      }
    },
    "onboarding.progress.read": {
      "spec": "005",
      "scope": "self",
      "description": "Progresso do onboarding",
      "cells": {
        "staff_no_tenant": "allow_scoped",
        "owner": "allow_scoped"
      }
    },
    "public.slug.check": {
      "spec": "005",
      "scope": "public",
      "description": "Disponibilidade de slug com sugestões",
      "cells": {}
    },
    "public.business.read": {
      "spec": "005",
      "scope": "public",
      "description": "Página pública do estabelecimento",
      "cells": {}
    },
    "tenant.client_profile.update": {
      "spec": "005",
      "scope": "network",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Dados cadastrais do Cliente (REQ-NEG-060/070)",
      "cells": {
        "owner": "allow"
      }
    },
    "tenant.client_profile.read": {
      "spec": "005",
      "scope": "network",
      "description": "Ler os dados cadastrais (documento mascarado)",
      "cells": {
        "owner": "allow"
      }
    },
    "internal.tenancy.terms_status": {
      "spec": "005",
      "scope": "internal",
      "description": "Portão dos termos do gateway (T063)",
      "cells": {}
    },
    "internal.tenancy.terms_publish": {
      "spec": "005",
      "scope": "internal",
      "description": "Versão nova dos termos (CLI do SRE)",
      "cells": {}
    },
    "internal.tenancy.fake_event": {
      "spec": "005",
      "scope": "internal",
      "description": "Eventos simulados de 006 e 007 (só local e teste)",
      "cells": {}
    },
    "public.vertical.list": {
      "spec": "005",
      "scope": "public",
      "description": "Verticais disponíveis (onboarding)",
      "cells": {}
    },
    "public.cep.lookup": {
      "spec": "005",
      "scope": "public",
      "description": "Endereço pelo CEP (onboarding e filiais)",
      "cells": {}
    },
    "public.business.visit": {
      "spec": "005",
      "scope": "public",
      "description": "Contagem de visitas da página pública",
      "cells": {}
    },
    "tenant.cnpj.lookup": {
      "spec": "005",
      "scope": "network",
      "description": "Consulta pública de CNPJ para preencher o cadastro",
      "cells": {
        "owner": "allow"
      }
    },
    "tenant.terms.read": {
      "spec": "005",
      "scope": "network",
      "description": "Termos vigentes e se já foram aceitos",
      "cells": {
        "professional": "allow",
        "receptionist": "allow",
        "manager": "allow",
        "owner": "allow"
      }
    },
    "tenant.terms.accept": {
      "spec": "005",
      "scope": "network",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Aceite dos termos (REQ-NEG-061)",
      "cells": {
        "owner": "allow"
      }
    },
    "business.read": {
      "spec": "005",
      "scope": "branch",
      "description": "Negócio, prontidão e visitas",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "business.create": {
      "spec": "005",
      "scope": "network",
      "description": "Criar negócio (REQ-NEG-070)",
      "cells": {
        "owner": "allow"
      }
    },
    "business.update": {
      "spec": "005",
      "scope": "network",
      "description": "Perfil público do negócio",
      "cells": {
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "business.publish": {
      "spec": "005",
      "scope": "network",
      "audit_category": "tenant_admin",
      "description": "Publicar o negócio (REQ-NEG-071)",
      "cells": {
        "owner": "allow"
      }
    },
    "business.unpublish": {
      "spec": "005",
      "scope": "network",
      "audit_category": "tenant_admin",
      "description": "Despublicar o negócio (REQ-NEG-071)",
      "cells": {
        "owner": "allow"
      }
    },
    "business.qr.download": {
      "spec": "005",
      "scope": "branch",
      "description": "Link e QR do negócio e das filiais",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "branch.read": {
      "spec": "005",
      "scope": "branch",
      "description": "Filiais (Gerente e Recepção: só as do escopo)",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "branch.create": {
      "spec": "005",
      "scope": "network",
      "description": "Criar filial (REQ-NEG-070)",
      "cells": {
        "owner": "allow"
      }
    },
    "branch.update": {
      "spec": "005",
      "scope": "branch",
      "description": "Editar filial (Gerente: só contato da própria filial)",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "branch.clone": {
      "spec": "005",
      "scope": "network",
      "description": "Clonar filial (REQ-NEG-021)",
      "cells": {
        "owner": "allow"
      }
    },
    "branch.change_state": {
      "spec": "005",
      "scope": "network",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Ativar, pausar e encerrar filial (REQ-NEG-071)",
      "cells": {
        "owner": "allow"
      }
    },
    "branch.hours.read": {
      "spec": "005",
      "scope": "branch",
      "description": "Horário de funcionamento e feriados",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "branch.hours.update": {
      "spec": "005",
      "scope": "branch",
      "description": "Editar horário e exceções (REQ-NEG-070)",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "slug.change_by_support": {
      "spec": "005",
      "scope": "platform",
      "audit_category": "support",
      "justification_required": true,
      "sensitive": true,
      "description": "Trocar ou bloquear slug publicado (REQ-NEG-041)",
      "cells": {
        "support": "allow",
        "sre": "allow"
      }
    },
    "tenancy_setting.health_deposit_range.read": {
      "spec": "005",
      "scope": "platform",
      "description": "Faixa do sinal de saúde (DF v0.9 D48)",
      "cells": {
        "support": "allow",
        "sre": "allow"
      }
    },
    "tenancy_setting.health_deposit_range.update": {
      "spec": "005",
      "scope": "platform",
      "audit_category": "management",
      "justification_required": true,
      "sensitive": true,
      "description": "Faixa do sinal de saúde (DF v0.9 D48; limites da PEN-08)",
      "cells": {
        "sre": "allow"
      }
    },
    "audit.search": {
      "spec": "004",
      "scope": "platform",
      "description": "G10 — pesquisar a trilha (recorte por perfil no domínio)",
      "cells": {
        "support": "allow",
        "finance_ops": "allow",
        "growth": "allow",
        "sre": "allow"
      }
    },
    "audit.export": {
      "spec": "004",
      "scope": "platform",
      "description": "G10 — exportar com justificativa (Fin/Ops só financeiras)",
      "cells": {
        "finance_ops": "allow",
        "sre": "allow"
      }
    },
    "audit.seals.read": {
      "spec": "004",
      "scope": "platform",
      "description": "Selos diários da cadeia",
      "cells": {
        "sre": "allow"
      }
    },
    "audit.dpo_temporary_access": {
      "spec": "004",
      "scope": "platform",
      "audit_category": "management",
      "justification_required": true,
      "sensitive": true,
      "description": "Acesso temporário do DPO à trilha (REQ-AUD-023)",
      "cells": {
        "sre": "allow"
      }
    },
    "tenant_audit.search": {
      "spec": "004",
      "scope": "network",
      "description": "Trilha do próprio tenant no painel (REQ-AUD-027)",
      "cells": {
        "owner": "allow"
      }
    },
    "feature_flag.read": {
      "spec": "004",
      "scope": "platform",
      "description": "G09 — ver flags e histórico",
      "cells": {
        "sre": "allow"
      }
    },
    "feature_flag.change": {
      "spec": "004",
      "scope": "platform",
      "audit_category": "management",
      "justification_required": true,
      "sensitive": true,
      "description": "DF 7 — Alterar feature flag",
      "cells": {
        "sre": "allow"
      }
    },
    "public.flags.evaluate": {
      "spec": "004",
      "scope": "public",
      "description": "Flags avaliadas para o contexto (tenant da credencial ou do slug)",
      "cells": {}
    },
    "internal.tenancy.audit_export": {
      "spec": "004",
      "scope": "internal",
      "description": "Migração dos registros provisórios da 002 para a trilha (T019)",
      "cells": {}
    },
    "internal.identity.audit_export": {
      "spec": "004",
      "scope": "internal",
      "description": "Migração dos registros provisórios da 003 para a trilha (T019)",
      "cells": {}
    },
    "internal.backoffice.audit_verify": {
      "spec": "004",
      "scope": "internal",
      "description": "Verificação e selo de um dia sob demanda (CLI)",
      "cells": {}
    },
    "internal.backoffice.flags_hygiene": {
      "spec": "004",
      "scope": "internal",
      "description": "Higiene das flags sob demanda (CLI)",
      "cells": {}
    },
    "internal.backoffice.audit_record": {
      "spec": "004",
      "scope": "internal",
      "description": "Registro de auditoria decidido no gateway (negadas e sessão de suporte)",
      "cells": {}
    },
    "catalog.read": {
      "spec": "006",
      "scope": "branch",
      "description": "Leitura completa do catálogo (inclui itens internos) no painel e /pro",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "catalog.group.manage": {
      "spec": "006",
      "scope": "network",
      "description": "Criar, editar e remover grupos de serviços (onboarding e painel)",
      "cells": {
        "owner": "allow"
      }
    },
    "catalog.service.create": {
      "spec": "006",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "description": "Cadastrar serviço (Gerente cria apenas na própria filial; Proprietário no negócio)",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "catalog.service.update": {
      "spec": "006",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Alterar preço, duração, estado ou arquivar serviço (Gerente apenas serviço exclusivo da própria filial)",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "catalog.service.delete": {
      "spec": "006",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Apagar serviço nunca utilizado (Gerente apenas serviço exclusivo da própria filial)",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "catalog.service.photo.manage": {
      "spec": "006",
      "scope": "branch",
      "description": "Enviar e remover fotos do serviço (até 5, sem EXIF; DF v0.11 D44)",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "catalog.branch_price.update": {
      "spec": "006",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Definir disponibilidade e preço próprio do serviço por filial",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "catalog.combo.manage": {
      "spec": "006",
      "scope": "network",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Criar e atualizar combos (exclusivo do Proprietário)",
      "cells": {
        "owner": "allow"
      }
    },
    "catalog.package.manage": {
      "spec": "006",
      "scope": "network",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Criar e atualizar pacotes de sessões (exclusivo do Proprietário)",
      "cells": {
        "owner": "allow"
      }
    },
    "catalog.import": {
      "spec": "006",
      "scope": "network",
      "audit_category": "tenant_admin",
      "description": "Importar catálogo de outro negócio do mesmo Cliente",
      "cells": {
        "owner": "allow"
      }
    },
    "admin.catalog.suggestions.read": {
      "spec": "006",
      "scope": "platform",
      "description": "Listar sugestões de serviços por vertical no back-office",
      "cells": {
        "growth": "allow",
        "sre": "allow"
      }
    },
    "admin.catalog.suggestions.manage": {
      "spec": "006",
      "scope": "platform",
      "audit_category": "management",
      "description": "Manter sugestões de serviços por vertical no back-office",
      "cells": {
        "growth": "allow",
        "sre": "allow"
      }
    },
    "public.catalog.read": {
      "spec": "006",
      "scope": "public",
      "description": "Catálogo público da página do estabelecimento (sem preço em saúde)",
      "cells": {}
    },
    "internal.catalog.version.read": {
      "spec": "006",
      "scope": "internal",
      "description": "Resolução de versões e planos para specs 008, 009 e 012",
      "cells": {}
    },
    "workforce.read": {
      "spec": "007",
      "scope": "branch",
      "description": "Leitura de colaboradores, vínculos e estado do recebedor (recorte por filial)",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "workforce.professional.create": {
      "spec": "007",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Cadastrar colaborador e vínculo de trabalho (Gerente apenas na própria filial)",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "workforce.professional.update": {
      "spec": "007",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Atualizar dados profissionais, registro ou filiais do colaborador",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "workforce.professional.services.update": {
      "spec": "007",
      "scope": "branch",
      "description": "Habilitar serviços/combos e sobrescrever duração/preço do colaborador",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "workforce.schedule.read": {
      "spec": "007",
      "scope": "branch",
      "description": "Consultar escalas de trabalho do colaborador",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "workforce.schedule.update": {
      "spec": "007",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "description": "Definir ou remover escala semanal por filial (com detecção de sobreposição)",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "workforce.time_off.read": {
      "spec": "007",
      "scope": "branch",
      "description": "Listar pedidos de folga e bloqueios (o motivo não sai em evento nem para consumidor)",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "workforce.time_off.create": {
      "spec": "007",
      "scope": "branch",
      "description": "Pedido de folga pelo colaborador ou lançamento direto pelo Gerente/Proprietário",
      "cells": {
        "professional": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "workforce.time_off.decide": {
      "spec": "007",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "description": "Aprovar ou rejeitar pedido de folga",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "workforce.time_off.cancel": {
      "spec": "007",
      "scope": "branch",
      "description": "Cancelar pedido de folga ou bloqueio futuro",
      "cells": {
        "professional": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "workforce.swap.read": {
      "spec": "007",
      "scope": "branch",
      "description": "Listar propostas de troca de turno",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "workforce.swap.propose": {
      "spec": "007",
      "scope": "self",
      "description": "Propor troca de turno com colega da mesma filial",
      "cells": {
        "professional": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "workforce.swap.progress": {
      "spec": "007",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "description": "Aceitar/rejeitar/cancelar (colegas) ou aprovar (Gerente/Proprietário) troca de turno",
      "cells": {
        "professional": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "workforce.commission.read": {
      "spec": "007",
      "scope": "branch",
      "description": "Ler configuração, regras versionadas e lançamentos de comissão (recorte por filial)",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow",
        "finance_ops": "allow"
      }
    },
    "workforce.commission.settings.update": {
      "spec": "007",
      "scope": "network",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Alterar base de cálculo e dedução de taxas do negócio (exclusivo do Proprietário; DF D17)",
      "cells": {
        "owner": "allow"
      }
    },
    "workforce.commission.rule.update": {
      "spec": "007",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Criar ou atualizar regra de comissão versionada com piso/teto",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "workforce.commission.simulate": {
      "spec": "007",
      "scope": "branch",
      "description": "Simular comissão com as regras vigentes",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "workforce.commission.self.read": {
      "spec": "007",
      "scope": "self",
      "description": "Ver exclusivamente as próprias comissões previstas e ajustes no /pro e app",
      "cells": {
        "professional": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow_scoped"
      }
    },
    "workforce.profile.self.read": {
      "spec": "007",
      "scope": "self",
      "description": "Ver próprio perfil profissional no /pro e app",
      "cells": {
        "professional": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow_scoped"
      }
    },
    "workforce.profile.self.update": {
      "spec": "007",
      "scope": "self",
      "description": "Editar própria foto, bio e especialidades no /pro e app (D44/C7)",
      "cells": {
        "professional": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow_scoped"
      }
    },
    "workforce.engagement.end": {
      "spec": "007",
      "scope": "network",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Encerrar vínculo de trabalho, revogar papel professional e preservar histórico",
      "cells": {
        "owner": "allow"
      }
    },
    "public.professionals.read": {
      "spec": "007",
      "scope": "public",
      "description": "Vitrine pública de colaboradores sem PII/vínculo/comissão",
      "cells": {}
    },
    "internal.workforce.read": {
      "spec": "007",
      "scope": "internal",
      "description": "Intervalos de trabalho e perfil interno para specs 008 e 009",
      "cells": {}
    },
    "internal.workforce.commission.quote": {
      "spec": "007",
      "scope": "internal",
      "description": "Cotação pura de comissão para specs 009, 012 e 018",
      "cells": {}
    },
    "internal.identity.people_resolve": {
      "spec": "007",
      "scope": "internal",
      "description": "Resolução de nome público por person_id sem PII de contato",
      "cells": {}
    },
    "internal.identity.staff_accepted_invitations": {
      "spec": "007",
      "scope": "internal",
      "description": "Quem aceitou o convite de colaborador, para o workforce ligar a pessoa ao cadastro",
      "cells": {}
    },
    "internal.identity.staff_invite": {
      "spec": "007",
      "scope": "internal",
      "description": "Convite de acesso do colaborador via cadastro no workforce",
      "cells": {}
    },
    "internal.identity.staff_revoke_role": {
      "spec": "007",
      "scope": "internal",
      "description": "Revogação do papel professional ao encerrar vínculo no workforce",
      "cells": {}
    },
    "internal.tenancy.branch_hours_read": {
      "spec": "007",
      "scope": "internal",
      "description": "Leitura interna de horário de funcionamento da filial para escala",
      "cells": {}
    },
    "internal.tenancy.businesses_summary_read": {
      "spec": "007",
      "scope": "internal",
      "description": "Leitura interna de negócios e filiais para vínculo e vertical",
      "cells": {}
    },
    "public.availability.read": {
      "spec": "008",
      "scope": "public",
      "description": "Consultar horários livres públicos (sem PII; com antecedência e horizonte)",
      "cells": {}
    },
    "scheduling.availability.staff_read": {
      "spec": "008",
      "scope": "branch",
      "description": "Consultar horários livres na visão da equipe (sem antecedência, com serviços internos)",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "scheduling.settings.read": {
      "spec": "008",
      "scope": "network",
      "description": "Ler configurações de agenda do negócio",
      "cells": {
        "manager": "allow",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "scheduling.settings.update": {
      "spec": "008",
      "scope": "network",
      "audit_category": "tenant_admin",
      "description": "Alterar grade, antecedência, horizonte e regra de escolha de profissional (exclusivo do Proprietário)",
      "cells": {
        "owner": "allow"
      }
    },
    "scheduling.override": {
      "spec": "008",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "description": "Ocupar horário fora da escala ou do horário da filial mediante motivo (nunca sobre folga ou ocupação)",
      "cells": {
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "internal.scheduling.settings.read": {
      "spec": "008",
      "scope": "internal",
      "description": "Leitura interna das configurações de agenda",
      "cells": {}
    },
    "internal.scheduling.occupancy.read": {
      "spec": "008",
      "scope": "internal",
      "description": "Listagem interna de ocupações por profissional e período",
      "cells": {}
    },
    "internal.scheduling.occupancy.write": {
      "spec": "008",
      "scope": "internal",
      "description": "Comandos internos de hold, extensão, confirmação, definitiva e liberação",
      "cells": {}
    },
    "scheduling.appointment.attend": {
      "spec": "009",
      "scope": "branch",
      "description": "Check-in, check-out, marcação de no-show e reversão (vedado ao suporte)",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "scheduling.appointment.reassign": {
      "spec": "009",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "description": "Troca de profissional e resolução de agendamentos afetados",
      "cells": {
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "internal.scheduling.appointment.read": {
      "spec": "009",
      "scope": "internal",
      "description": "Leitura interna de agendamentos na janela para 005 e 007",
      "cells": {}
    },
    "internal.identity.consumer.lookup": {
      "spec": "009",
      "scope": "internal",
      "description": "Busca interna de consumer_id por HMAC do telefone sem PII",
      "cells": {}
    },
    "policy.read": {
      "spec": "010",
      "scope": "branch",
      "description": "DF 7 / D55 — Ver política, versões e contador de faltas",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "finance_ops": "allow",
        "support": "allow_in_support_session"
      }
    },
    "policy.update": {
      "spec": "010",
      "scope": "network",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "DF 7 / D55 — Configurar política de cancelamento, no-show e exceções",
      "cells": {
        "owner": "allow"
      }
    },
    "policy.fee.waive": {
      "spec": "010",
      "scope": "branch",
      "audit_category": "financial",
      "sensitive": true,
      "description": "DF 7 / D55 — Abonar multa (Gerente com limite configurável, Proprietário e Fin/Ops)",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow",
        "finance_ops": "allow"
      }
    },
    "policy.dispute.read": {
      "spec": "010",
      "scope": "branch",
      "description": "DF 7 / D55 — Listar fila de contestações da filial",
      "cells": {
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "policy.dispute.decide": {
      "spec": "010",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "description": "DF 7 / D55 — Decidir contestação de multa na filial",
      "cells": {
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "consumer.policy.dispute.open": {
      "spec": "010",
      "scope": "self",
      "description": "DF 7 / D55 — Consumidor contesta multa ou registra não atendimento",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "internal.scheduling.policy.evaluate": {
      "spec": "010",
      "scope": "internal",
      "description": "Avaliação interna de política para 009 e telas",
      "cells": {}
    },
    "ops.scheduling.fee_forms.update": {
      "spec": "010",
      "scope": "platform",
      "audit_category": "management",
      "justification_required": true,
      "sensitive": true,
      "description": "D55 — Back-office define formas de multa permitidas",
      "cells": {
        "sre": "allow"
      }
    },
    "consumer.notification.devices.register": {
      "spec": "011",
      "scope": "self",
      "description": "REQ-NOT-003 — Consumidor registra dispositivo para push ou Web Push",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.notification.inbox.read": {
      "spec": "011",
      "scope": "self",
      "description": "REQ-NOT-003 — Consumidor lê central de avisos",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.notification.preferences.read": {
      "spec": "011",
      "scope": "self",
      "description": "REQ-NOT-040 — Consumidor consulta preferências de notificação",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.notification.preferences.update": {
      "spec": "011",
      "scope": "self",
      "description": "REQ-NOT-040 — Consumidor atualiza preferências de notificação",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "tenant.notification.settings.update": {
      "spec": "011",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "description": "REQ-NOT-010/032/033 — Tenant configura lembretes, nota curta e serviços discretos",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "internal.notification.dispatch": {
      "spec": "011",
      "scope": "internal",
      "description": "REQ-NOT-071 — Outros domínios solicitam envio de notificação",
      "cells": {}
    },
    "ops.notification.templates.update": {
      "spec": "011",
      "scope": "platform",
      "audit_category": "management",
      "justification_required": true,
      "description": "REQ-NOT-030 — Gestão edita modelos de notificação",
      "cells": {
        "sre": "allow"
      }
    },
    "ops.notification.policy.update": {
      "spec": "011",
      "scope": "platform",
      "audit_category": "management",
      "justification_required": true,
      "description": "REQ-NOT-003 — Gestão edita política de canais",
      "cells": {
        "sre": "allow"
      }
    },
    "ops.notification.limits.update": {
      "spec": "011",
      "scope": "platform",
      "audit_category": "management",
      "justification_required": true,
      "description": "REQ-NOT-062 — Gestão edita limites de SMS/WhatsApp",
      "cells": {
        "sre": "allow"
      }
    },
    "internal.notification.request": {
      "spec": "011",
      "scope": "internal",
      "description": "REQ-NOT-071 — Outros domínios solicitam envio de notificação",
      "cells": {}
    },
    "consumer.notification.device.register": {
      "spec": "011",
      "scope": "self",
      "description": "REQ-NOT-003 — Consumidor registra dispositivo para push ou Web Push",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "public.notification.unsubscribe": {
      "spec": "011",
      "scope": "public",
      "description": "REQ-NOT-041 — Descadastro em um clique sem login",
      "cells": {}
    },
    "public.appointment.manage.read": {
      "spec": "011",
      "scope": "public",
      "description": "REQ-NOT-020 — Leitura do agendamento pelo link de gestão",
      "cells": {}
    },
    "public.appointment.manage.confirm": {
      "spec": "011",
      "scope": "public",
      "description": "REQ-NOT-012 — Confirmação de presença pelo link de gestão",
      "cells": {}
    },
    "public.appointment.manage.change": {
      "spec": "011",
      "scope": "public",
      "description": "REQ-NOT-021 — Remarcação ou cancelamento pelo link de gestão com OTP",
      "cells": {}
    },
    "notification.settings.update": {
      "spec": "011",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "description": "REQ-NOT-010/032/033 — Tenant configura lembretes, nota curta e serviços discretos",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "notification.usage.read": {
      "spec": "011",
      "scope": "branch",
      "description": "REQ-NOT-062 — Leitura do consumo de notificações do tenant",
      "cells": {
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "notification.template.update": {
      "spec": "011",
      "scope": "platform",
      "audit_category": "management",
      "justification_required": true,
      "description": "REQ-NOT-030 — Gestão edita modelos de notificação",
      "cells": {
        "sre": "allow"
      }
    },
    "notification.channel_policy.update": {
      "spec": "011",
      "scope": "platform",
      "audit_category": "management",
      "justification_required": true,
      "description": "REQ-NOT-003 — Gestão edita política de canais",
      "cells": {
        "sre": "allow"
      }
    },
    "public.notification.provider_webhook": {
      "spec": "011",
      "scope": "public",
      "description": "REQ-NOT-060 — Webhook assinado de provedores de notificação",
      "cells": {}
    },
    "pro.notification.preferences": {
      "spec": "011",
      "scope": "self",
      "description": "REQ-NOT-043/050/051 — Preferências de avisos da equipe (K05/KD5)",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "tenant.notification.inbox.read": {
      "spec": "011",
      "scope": "branch",
      "description": "REQ-NOT-050/051 — Central de avisos e stream SSE da equipe (P28)",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "consumer.payment.create": {
      "spec": "012",
      "scope": "self",
      "audit_category": "financial",
      "description": "Iniciar checkout Pix ou cartão (C10/C11/W13)",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.card.list": {
      "spec": "012",
      "scope": "self",
      "description": "Listar cartões salvos do consumidor",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.card.remove": {
      "spec": "012",
      "scope": "self",
      "audit_category": "financial",
      "description": "Remover cartão salvo do consumidor",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.card.consent": {
      "spec": "012",
      "scope": "self",
      "description": "Autorizar cobrança recorrente num cartão salvo do consumidor",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.balance.list": {
      "spec": "012",
      "scope": "self",
      "description": "Listar saldos de sessões do consumidor",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.payment_request.read": {
      "spec": "012",
      "scope": "self",
      "description": "Ler pedido de pagamento do consumidor",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "payments.payee.register": {
      "spec": "012",
      "scope": "network",
      "audit_category": "financial",
      "sensitive": true,
      "description": "Cadastrar recebedor (O05)",
      "cells": {
        "owner": "allow",
        "professional": "allow_scoped"
      }
    },
    "payments.payee.read": {
      "spec": "012",
      "scope": "network",
      "description": "Listar recebedores do estabelecimento ou do próprio colaborador (O05/KD7)",
      "cells": {
        "owner": "allow",
        "manager": "allow",
        "professional": "allow_scoped",
        "finance_ops": "allow"
      }
    },
    "payments.payee.change_bank_account": {
      "spec": "012",
      "scope": "network",
      "audit_category": "financial",
      "sensitive": true,
      "description": "Trocar conta bancária do recebedor (O05)",
      "cells": {
        "owner": "allow",
        "professional": "allow_scoped"
      }
    },
    "payments.on_site.record": {
      "spec": "012",
      "scope": "branch",
      "audit_category": "financial",
      "description": "Registrar pagamento no local (KD8)",
      "cells": {
        "receptionist": "allow_scoped",
        "professional": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "payments.on_site.void": {
      "spec": "012",
      "scope": "branch",
      "audit_category": "financial",
      "description": "Anulação de pagamento no local (até 24h equipe; >24h proprietário)",
      "cells": {
        "receptionist": "allow_scoped",
        "professional": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "payments.payment_request.create": {
      "spec": "012",
      "scope": "branch",
      "audit_category": "financial",
      "description": "Criar pedido de pagamento presencial",
      "cells": {
        "receptionist": "allow_scoped",
        "professional": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "payments.consumer_balance.list": {
      "spec": "012",
      "scope": "branch",
      "description": "Listar pacotes de sessões de um cliente (P06, criação de série pela equipe)",
      "cells": {
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "payments.finance.read": {
      "spec": "012",
      "scope": "branch",
      "audit_category": "financial",
      "description": "Painel financeiro do estabelecimento (P21)",
      "cells": {
        "owner": "allow",
        "manager": {
          "allow_if_granted": "manager.billing.view"
        }
      }
    },
    "payments.refund.manual": {
      "spec": "012",
      "scope": "network",
      "audit_category": "financial",
      "sensitive": true,
      "justification_required": true,
      "description": "Estorno manual pelo estabelecimento ou gestão",
      "cells": {
        "owner": "allow",
        "finance_ops": "allow"
      }
    },
    "payments.fee_config.update": {
      "spec": "012",
      "scope": "platform",
      "audit_category": "financial",
      "sensitive": true,
      "justification_required": true,
      "description": "Configuração versionada de taxas da Koovela (dupla aprovação)",
      "cells": {
        "finance_ops": "allow",
        "sre": "allow"
      }
    },
    "payments.reconciliation.read": {
      "spec": "012",
      "scope": "platform",
      "description": "Listar divergências de conciliação (G08)",
      "cells": {
        "finance_ops": "allow"
      }
    },
    "payments.reconciliation.close": {
      "spec": "012",
      "scope": "platform",
      "audit_category": "financial",
      "sensitive": true,
      "justification_required": true,
      "description": "Encerrar divergência de conciliação (G08)",
      "cells": {
        "finance_ops": "allow"
      }
    },
    "payments.chargebacks.read": {
      "spec": "012",
      "scope": "platform",
      "description": "Listar chargebacks por tenant (G08)",
      "cells": {
        "finance_ops": "allow"
      }
    },
    "payments.tenant_chargebacks.read": {
      "spec": "012",
      "scope": "network",
      "description": "Listar chargebacks do estabelecimento (P21)",
      "cells": {
        "owner": "allow",
        "finance_ops": "allow"
      }
    },
    "internal.payments.balance.write": {
      "spec": "012",
      "scope": "internal",
      "audit_category": "financial",
      "description": "Operação interna de saldo de sessões",
      "cells": {}
    },
    "internal.payments.card_consent.read": {
      "spec": "012",
      "scope": "internal",
      "description": "Consentimento recorrente do cartão salvo, para a 013 (somente leitura)",
      "cells": {}
    },
    "internal.payments.recurring_charge.create": {
      "spec": "012",
      "scope": "internal",
      "audit_category": "financial",
      "description": "Cobrança do sinal de uma ocorrência de série no cartão com consentimento recorrente (013)",
      "cells": {}
    },
    "internal.payments.idle_fee.read": {
      "spec": "014",
      "scope": "internal",
      "description": "Taxa de horário ocioso, vigente e retida, para a P08 (somente leitura)",
      "cells": {}
    },
    "internal.payments.metrics.read": {
      "spec": "012",
      "scope": "internal",
      "description": "Métricas mensais de pagamentos",
      "cells": {}
    },
    "public.payments.psp_webhook": {
      "spec": "012",
      "scope": "public",
      "description": "Webhook do PSP autenticado por assinatura",
      "cells": {}
    },
    "consumer.series.create": {
      "spec": "013",
      "scope": "self",
      "description": "Spec 013 — Consumidor transforma o próprio agendamento em série (se o negócio permitir)",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.series.list": {
      "spec": "013",
      "scope": "self",
      "description": "Spec 013 — Minhas séries (C14/W16)",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "scheduling.series.read": {
      "spec": "013",
      "scope": "branch",
      "description": "Spec 013 — Gestão de séries recorrentes da filial (P06)",
      "cells": {
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "scheduling.series.create": {
      "spec": "013",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "description": "Spec 013 — Equipe cria série para o consumidor",
      "cells": {
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "series.occurrence.change": {
      "spec": "013",
      "scope": "branch",
      "description": "Spec 013 — Remarcar, cancelar e escolher alternativa com alcance explícito (a própria para consumidor e colaborador)",
      "cells": {
        "consumer": "allow_scoped",
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "series.command": {
      "spec": "013",
      "scope": "branch",
      "description": "Spec 013 — Pausar, retomar, encerrar e trocar pagamento (a própria para consumidor e colaborador); passar a outro profissional só recepção, gerente e proprietário",
      "cells": {
        "consumer": "allow_scoped",
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "scheduling.series.configure": {
      "spec": "013",
      "scope": "network",
      "audit_category": "tenant_admin",
      "description": "Spec 013 — Configurar séries do negócio (criação pelo consumidor, N faltas seguidas para pausa)",
      "cells": {
        "owner": "allow"
      }
    },
    "public.review.read": {
      "spec": "016",
      "scope": "public",
      "description": "Avaliações e notas publicadas do estabelecimento (C04/C06, W07/W09)",
      "cells": {}
    },
    "internal.review.ratings": {
      "spec": "016",
      "scope": "internal",
      "description": "Notas para a busca da spec 024",
      "cells": {}
    },
    "consumer.review.read": {
      "spec": "016",
      "scope": "self",
      "description": "Ver a própria avaliação e se o atendimento pode ser avaliado (C16/W18)",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.review.create": {
      "spec": "016",
      "scope": "self",
      "description": "Avaliar o próprio atendimento concluído (C16/W18)",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.review.edit": {
      "spec": "016",
      "scope": "self",
      "description": "Editar a própria avaliação em até 14 dias",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.review.remove": {
      "spec": "016",
      "scope": "self",
      "description": "Remover a própria avaliação a qualquer momento",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "engagement.review.read": {
      "spec": "016",
      "scope": "branch",
      "description": "Ver as avaliações do negócio (P24), as da filial ou, para o colaborador, as próprias (K05)",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "engagement.review.settings": {
      "spec": "016",
      "scope": "network",
      "description": "Mostrar ou não as avaliações na página (REQ-AVA-010)",
      "cells": {
        "owner": "allow"
      }
    },
    "engagement.review.report": {
      "spec": "016",
      "scope": "branch",
      "description": "Denunciar uma avaliação publicada à moderação (P24, REQ-AVA-032)",
      "cells": {
        "professional": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "admin.review.queue": {
      "spec": "016",
      "scope": "platform",
      "description": "Fila de moderação das avaliações retidas e denunciadas (G30)",
      "cells": {
        "support": "allow"
      }
    },
    "admin.review.moderate": {
      "spec": "016",
      "scope": "platform",
      "audit_category": "management",
      "description": "Publicar, manter ou remover uma avaliação, com motivo (REQ-AVA-033)",
      "cells": {
        "support": "allow"
      }
    },
    "admin.review.terms.read": {
      "spec": "016",
      "scope": "platform",
      "description": "Termos e limites da triagem (G31)",
      "cells": {
        "support": "allow"
      }
    },
    "admin.review.terms.update": {
      "spec": "016",
      "scope": "platform",
      "audit_category": "management",
      "description": "Nova versão dos termos e limites da triagem (REQ-AVA-031)",
      "cells": {
        "support": "allow"
      }
    },
    "internal.identity.staff_contacts": {
      "spec": "016",
      "scope": "internal",
      "description": "Nome e e-mail de quem recebe um aviso da equipe",
      "cells": {}
    },
    "internal.identity.staff_names": {
      "spec": "020",
      "scope": "internal",
      "description": "Nome de quem da equipe escreveu, pelo id da conta",
      "cells": {}
    },
    "consumer.waitlist.join": {
      "spec": "014",
      "scope": "self",
      "description": "Entrar na fila de espera de um negócio (C17/W19)",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.waitlist.list": {
      "spec": "014",
      "scope": "self",
      "description": "Ver as próprias entradas na fila de espera (C17/W19)",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.waitlist.leave": {
      "spec": "014",
      "scope": "self",
      "description": "Sair da fila de espera a qualquer momento",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.offer.read": {
      "spec": "014",
      "scope": "self",
      "description": "Ver a vaga que a fila ofereceu (C17/W19)",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.offer.accept": {
      "spec": "014",
      "scope": "self",
      "description": "Aceitar a vaga e abrir a reserva",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.offer.dismiss": {
      "spec": "014",
      "scope": "self",
      "description": "Dispensar a vaga e continuar na fila",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.offer.optin": {
      "spec": "014",
      "scope": "self",
      "description": "Escolher de quais estabelecimentos e por qual canal recebe ofertas (C12/W14, C18/W20)",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "public.offer.unsubscribe": {
      "spec": "014",
      "scope": "public",
      "description": "Sair das ofertas em um clique, pelo link assinado, sem login",
      "cells": {}
    },
    "scheduling.waitlist.read": {
      "spec": "014",
      "scope": "branch",
      "description": "Spec 014 — Ver a fila de espera da filial com quem encaixa em cada horário livre (P07)",
      "cells": {
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "scheduling.waitlist.book": {
      "spec": "014",
      "scope": "branch",
      "description": "Spec 014 — Encaixar pela fila de espera (agendamento manual)",
      "cells": {
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "scheduling.waitlist.settings": {
      "spec": "014",
      "scope": "network",
      "audit_category": "tenant_admin",
      "description": "Spec 014 — Ligar ou desligar a oferta automática à fila",
      "cells": {
        "owner": "allow"
      }
    },
    "scheduling.idle_rule.read": {
      "spec": "014",
      "scope": "network",
      "description": "Spec 014 — Ver a regra de horário ocioso, os limites da plataforma e a taxa (P08)",
      "cells": {
        "owner": "allow"
      }
    },
    "scheduling.idle_rule.update": {
      "spec": "014",
      "scope": "network",
      "audit_category": "tenant_admin",
      "description": "Spec 014 — Ligar, mudar ou desligar a regra de horário ocioso (REQ-FIL-030)",
      "cells": {
        "owner": "allow"
      }
    },
    "scheduling.idle_limits.read": {
      "spec": "014",
      "scope": "platform",
      "description": "Limites do horário ocioso e versões anteriores (G29)",
      "cells": {
        "growth": "allow",
        "sre": "allow"
      }
    },
    "scheduling.idle_limits.update": {
      "spec": "014",
      "scope": "platform",
      "audit_category": "management",
      "sensitive": true,
      "justification_required": true,
      "description": "Nova versão dos limites do horário ocioso, sem segunda aprovação (G29; D61)",
      "cells": {
        "growth": "allow",
        "sre": "allow"
      }
    },
    "public.care_consent.read": {
      "spec": "020",
      "scope": "public",
      "description": "Abrir pedido de consentimento para anotações pelo link de uso único (W31)",
      "cells": {}
    },
    "public.care_consent.decide": {
      "spec": "020",
      "scope": "public",
      "description": "Aceitar ou recusar pedido de consentimento pelo link de uso único (W31)",
      "cells": {}
    },
    "consumer.care_consent.read": {
      "spec": "020",
      "scope": "self",
      "description": "Ver pedidos e consentimentos por negócio, com texto vigente e documento (C32/C33/W32)",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "consumer.care_consent.decide": {
      "spec": "020",
      "scope": "self",
      "description": "Dar, recusar ou revogar consentimento para anotações em um negócio (C32/C33/W32)",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "care.settings.manage": {
      "spec": "020",
      "scope": "network",
      "audit_category": "tenant_admin",
      "description": "Ligar/desligar anotações de atendimento e configurar conjunto de modelos (P26)",
      "cells": {
        "owner": "allow"
      }
    },
    "care.consent.request": {
      "spec": "020",
      "scope": "branch",
      "description": "Pedir consentimento (link ou OTP no balcão) e confirmar o código digitado pelo consumidor (P10)",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow"
      }
    },
    "internal.engagement.care_consent_link": {
      "spec": "020",
      "scope": "internal",
      "description": "Emitir link de uso único do pedido de consentimento na hora do envio pelo notification",
      "cells": {}
    },
    "internal.tenancy.business_document": {
      "spec": "020",
      "scope": "internal",
      "description": "Nome, tipo de pessoa e CNPJ ou CPF mascarado do negócio para o texto de consentimento (D73)",
      "cells": {}
    },
    "internal.identity.care_otp_issue": {
      "spec": "020",
      "scope": "internal",
      "description": "Emitir desafio OTP no celular do consumidor para consentimento no balcão (020)",
      "cells": {}
    },
    "internal.identity.care_otp_verify": {
      "spec": "020",
      "scope": "internal",
      "description": "Conferir código OTP de consentimento no balcão (020)",
      "cells": {}
    },
    "care_note.write": {
      "spec": "020",
      "scope": "self",
      "audit_category": "tenant_admin",
      "description": "Registrar anotação de atendimento, editar em 24h, criar adendo e enviar foto (K02/KD2)",
      "cells": {
        "professional": "allow_scoped",
        "owner": "allow",
        "receptionist": "deny",
        "manager": "deny",
        "support": "deny",
        "sre": "deny"
      }
    },
    "consumer.care_note.read": {
      "spec": "020",
      "scope": "self",
      "audit_category": "tenant_admin",
      "description": "Ler as próprias anotações de atendimento e adendos (C03/W06)",
      "cells": {
        "consumer": "allow_scoped"
      }
    },
    "care_alert.read": {
      "spec": "020",
      "scope": "branch",
      "audit_category": "tenant_admin",
      "description": "Consultar alerta de cuidado (profissional com agendamento vê o texto; recepção vê só has_active_alert)",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "deny",
        "sre": "deny"
      }
    },
    "care_alert.read_content": {
      "spec": "020",
      "scope": "self",
      "audit_category": "tenant_admin",
      "description": "Ler o conteúdo de alerta de cuidado (recepção, suporte e SRE sempre negados)",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "deny",
        "manager": {
          "allow_if_granted": "manager.care_note.read"
        },
        "owner": "allow",
        "support": "deny",
        "sre": "deny"
      }
    },
    "care_alert.write": {
      "spec": "020",
      "scope": "self",
      "audit_category": "tenant_admin",
      "description": "Criar ou desativar alerta de cuidado (K02/KD2)",
      "cells": {
        "professional": "allow_scoped",
        "owner": "allow",
        "receptionist": "deny",
        "manager": "deny",
        "support": "deny",
        "sre": "deny"
      }
    },
    "consumer_record.read": {
      "spec": "020",
      "scope": "branch",
      "description": "Consultar ficha consolidada do consumidor no negócio (P09)",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session"
      }
    },
    "consumer_record.write": {
      "spec": "020",
      "scope": "branch",
      "description": "Atualizar preferências não sensíveis da ficha do consumidor (P09)",
      "cells": {
        "professional": "allow_scoped",
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "deny",
        "sre": "deny"
      }
    },
    "consumer_base.read": {
      "spec": "020",
      "scope": "branch",
      "description": "Listar e buscar base de consumidores por nome/celular (nunca por texto de anotação) (P11)",
      "cells": {
        "receptionist": "allow_scoped",
        "manager": "allow_scoped",
        "owner": "allow",
        "support": "allow_in_support_session",
        "sre": "deny"
      }
    },
    "consumer_base.export": {
      "spec": "020",
      "scope": "network",
      "audit_category": "tenant_admin",
      "sensitive": true,
      "description": "Exportar base de consumidores sem anotações nem alertas (só Proprietário com reautenticação) (P11)",
      "cells": {
        "owner": "allow",
        "manager": "deny",
        "receptionist": "deny",
        "professional": "deny",
        "support": "deny",
        "sre": "deny"
      }
    }
  }
};

export type ActionId =
  | 'public.health.read'
  | 'internal.tenancy.provision'
  | 'internal.tenancy.status'
  | 'internal.tenancy.transition'
  | 'ops.tenancy.list'
  | 'ops.tenancy.action'
  | 'ops.tenancy.migration_runs'
  | 'tenant.schema.provision'
  | 'public.otp.request'
  | 'public.otp.verify'
  | 'public.otp.delivery'
  | 'public.email.confirm'
  | 'public.staff.login'
  | 'public.staff.mfa'
  | 'public.passkey.options'
  | 'public.passkey.verify'
  | 'public.invitation.accept'
  | 'public.staff.activate'
  | 'public.staff.signup'
  | 'public.staff.signup_confirm'
  | 'session.refresh'
  | 'webhook.sms.delivery'
  | 'internal.identity.jwks'
  | 'internal.identity.authz_context'
  | 'internal.identity.privileged_action'
  | 'internal.identity.platform_admin_bootstrap'
  | 'internal.identity.owner_invite'
  | 'internal.identity.tenant_owner_grant'
  | 'internal.identity.consumer.pre_register'
  | 'consumer.profile.read'
  | 'consumer.profile.update'
  | 'consumer.account.delete'
  | 'consumer.phone.change'
  | 'self.sessions.list'
  | 'self.sessions.revoke'
  | 'session.step_up'
  | 'session.switch_tenant'
  | 'team.view'
  | 'team.invite'
  | 'team.update_role'
  | 'team.remove'
  | 'team.revoke_sessions'
  | 'platform_admin.list'
  | 'platform_admin.me'
  | 'platform_admin.create'
  | 'platform_admin.deactivate'
  | 'staff.mfa.reset'
  | 'support_session.open'
  | 'support_session.end_by_agent'
  | 'support_session.banner'
  | 'support_session.list_for_tenant'
  | 'support_session.end_by_tenant'
  | 'appointment.create'
  | 'schedule.own.view'
  | 'schedule.others.view'
  | 'appointment.cancel'
  | 'care_note.read'
  | 'catalog.service.manage'
  | 'billing.branch_revenue.view'
  | 'billing.network_revenue.view'
  | 'commission.view'
  | 'commission.manage'
  | 'nfse.issue'
  | 'loyalty.configure'
  | 'discount.grant'
  | 'review.reply'
  | 'payout.recipient.manage'
  | 'payment.refund'
  | 'onboarding.start'
  | 'onboarding.progress.read'
  | 'public.slug.check'
  | 'public.business.read'
  | 'tenant.client_profile.update'
  | 'tenant.client_profile.read'
  | 'internal.tenancy.terms_status'
  | 'internal.tenancy.terms_publish'
  | 'internal.tenancy.fake_event'
  | 'public.vertical.list'
  | 'public.cep.lookup'
  | 'public.business.visit'
  | 'tenant.cnpj.lookup'
  | 'tenant.terms.read'
  | 'tenant.terms.accept'
  | 'business.read'
  | 'business.create'
  | 'business.update'
  | 'business.publish'
  | 'business.unpublish'
  | 'business.qr.download'
  | 'branch.read'
  | 'branch.create'
  | 'branch.update'
  | 'branch.clone'
  | 'branch.change_state'
  | 'branch.hours.read'
  | 'branch.hours.update'
  | 'slug.change_by_support'
  | 'tenancy_setting.health_deposit_range.read'
  | 'tenancy_setting.health_deposit_range.update'
  | 'audit.search'
  | 'audit.export'
  | 'audit.seals.read'
  | 'audit.dpo_temporary_access'
  | 'tenant_audit.search'
  | 'feature_flag.read'
  | 'feature_flag.change'
  | 'public.flags.evaluate'
  | 'internal.tenancy.audit_export'
  | 'internal.identity.audit_export'
  | 'internal.backoffice.audit_verify'
  | 'internal.backoffice.flags_hygiene'
  | 'internal.backoffice.audit_record'
  | 'catalog.read'
  | 'catalog.group.manage'
  | 'catalog.service.create'
  | 'catalog.service.update'
  | 'catalog.service.delete'
  | 'catalog.service.photo.manage'
  | 'catalog.branch_price.update'
  | 'catalog.combo.manage'
  | 'catalog.package.manage'
  | 'catalog.import'
  | 'admin.catalog.suggestions.read'
  | 'admin.catalog.suggestions.manage'
  | 'public.catalog.read'
  | 'internal.catalog.version.read'
  | 'workforce.read'
  | 'workforce.professional.create'
  | 'workforce.professional.update'
  | 'workforce.professional.services.update'
  | 'workforce.schedule.read'
  | 'workforce.schedule.update'
  | 'workforce.time_off.read'
  | 'workforce.time_off.create'
  | 'workforce.time_off.decide'
  | 'workforce.time_off.cancel'
  | 'workforce.swap.read'
  | 'workforce.swap.propose'
  | 'workforce.swap.progress'
  | 'workforce.commission.read'
  | 'workforce.commission.settings.update'
  | 'workforce.commission.rule.update'
  | 'workforce.commission.simulate'
  | 'workforce.commission.self.read'
  | 'workforce.profile.self.read'
  | 'workforce.profile.self.update'
  | 'workforce.engagement.end'
  | 'public.professionals.read'
  | 'internal.workforce.read'
  | 'internal.workforce.commission.quote'
  | 'internal.identity.people_resolve'
  | 'internal.identity.staff_accepted_invitations'
  | 'internal.identity.staff_invite'
  | 'internal.identity.staff_revoke_role'
  | 'internal.tenancy.branch_hours_read'
  | 'internal.tenancy.businesses_summary_read'
  | 'public.availability.read'
  | 'scheduling.availability.staff_read'
  | 'scheduling.settings.read'
  | 'scheduling.settings.update'
  | 'scheduling.override'
  | 'internal.scheduling.settings.read'
  | 'internal.scheduling.occupancy.read'
  | 'internal.scheduling.occupancy.write'
  | 'scheduling.appointment.attend'
  | 'scheduling.appointment.reassign'
  | 'internal.scheduling.appointment.read'
  | 'internal.identity.consumer.lookup'
  | 'policy.read'
  | 'policy.update'
  | 'policy.fee.waive'
  | 'policy.dispute.read'
  | 'policy.dispute.decide'
  | 'consumer.policy.dispute.open'
  | 'internal.scheduling.policy.evaluate'
  | 'ops.scheduling.fee_forms.update'
  | 'consumer.notification.devices.register'
  | 'consumer.notification.inbox.read'
  | 'consumer.notification.preferences.read'
  | 'consumer.notification.preferences.update'
  | 'tenant.notification.settings.update'
  | 'internal.notification.dispatch'
  | 'ops.notification.templates.update'
  | 'ops.notification.policy.update'
  | 'ops.notification.limits.update'
  | 'internal.notification.request'
  | 'consumer.notification.device.register'
  | 'public.notification.unsubscribe'
  | 'public.appointment.manage.read'
  | 'public.appointment.manage.confirm'
  | 'public.appointment.manage.change'
  | 'notification.settings.update'
  | 'notification.usage.read'
  | 'notification.template.update'
  | 'notification.channel_policy.update'
  | 'public.notification.provider_webhook'
  | 'pro.notification.preferences'
  | 'tenant.notification.inbox.read'
  | 'consumer.payment.create'
  | 'consumer.card.list'
  | 'consumer.card.remove'
  | 'consumer.card.consent'
  | 'consumer.balance.list'
  | 'consumer.payment_request.read'
  | 'payments.payee.register'
  | 'payments.payee.read'
  | 'payments.payee.change_bank_account'
  | 'payments.on_site.record'
  | 'payments.on_site.void'
  | 'payments.payment_request.create'
  | 'payments.consumer_balance.list'
  | 'payments.finance.read'
  | 'payments.refund.manual'
  | 'payments.fee_config.update'
  | 'payments.reconciliation.read'
  | 'payments.reconciliation.close'
  | 'payments.chargebacks.read'
  | 'payments.tenant_chargebacks.read'
  | 'internal.payments.balance.write'
  | 'internal.payments.card_consent.read'
  | 'internal.payments.recurring_charge.create'
  | 'internal.payments.idle_fee.read'
  | 'internal.payments.metrics.read'
  | 'public.payments.psp_webhook'
  | 'consumer.series.create'
  | 'consumer.series.list'
  | 'scheduling.series.read'
  | 'scheduling.series.create'
  | 'series.occurrence.change'
  | 'series.command'
  | 'scheduling.series.configure'
  | 'public.review.read'
  | 'internal.review.ratings'
  | 'consumer.review.read'
  | 'consumer.review.create'
  | 'consumer.review.edit'
  | 'consumer.review.remove'
  | 'engagement.review.read'
  | 'engagement.review.settings'
  | 'engagement.review.report'
  | 'admin.review.queue'
  | 'admin.review.moderate'
  | 'admin.review.terms.read'
  | 'admin.review.terms.update'
  | 'internal.identity.staff_contacts'
  | 'internal.identity.staff_names'
  | 'consumer.waitlist.join'
  | 'consumer.waitlist.list'
  | 'consumer.waitlist.leave'
  | 'consumer.offer.read'
  | 'consumer.offer.accept'
  | 'consumer.offer.dismiss'
  | 'consumer.offer.optin'
  | 'public.offer.unsubscribe'
  | 'scheduling.waitlist.read'
  | 'scheduling.waitlist.book'
  | 'scheduling.waitlist.settings'
  | 'scheduling.idle_rule.read'
  | 'scheduling.idle_rule.update'
  | 'scheduling.idle_limits.read'
  | 'scheduling.idle_limits.update'
  | 'public.care_consent.read'
  | 'public.care_consent.decide'
  | 'consumer.care_consent.read'
  | 'consumer.care_consent.decide'
  | 'care.settings.manage'
  | 'care.consent.request'
  | 'internal.engagement.care_consent_link'
  | 'internal.tenancy.business_document'
  | 'internal.identity.care_otp_issue'
  | 'internal.identity.care_otp_verify'
  | 'care_note.write'
  | 'consumer.care_note.read'
  | 'care_alert.read'
  | 'care_alert.read_content'
  | 'care_alert.write'
  | 'consumer_record.read'
  | 'consumer_record.write'
  | 'consumer_base.read'
  | 'consumer_base.export';
