// Gerado por `pnpm flags:generate` de packages/contracts/flags/flags.yaml. Não edite.
import type { FlagDefinition } from '../types.ts';

export const FLAG_KEYS = ["catalog.enabled","discovery.home_tab","engagement.care_notes","engagement.reviews","notification.enabled","notification.whatsapp","payments.checkout_kill","payments.enabled","platform.example_banner","scheduling.appointments","scheduling.engine","scheduling.idle","scheduling.policy","scheduling.series","scheduling.waitlist","tenancy.business_onboarding","workforce.enabled"] as const;
export type FlagKey = (typeof FLAG_KEYS)[number];
export const DEFINITIONS: Readonly<Record<FlagKey, FlagDefinition>> = {
  "catalog.enabled": {
    "client": true,
    "description": "Catálogo de serviços, combos e pacotes de sessões (spec 006); desligada até a liberação gradual",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-09-30",
    "spec": "006"
  },
  "discovery.home_tab": {
    "client": true,
    "description": "Aba Início (C00) do app do consumidor, da vitrine da fase 2 (spec 024); desligada até a vitrine existir",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-12-31",
    "spec": "024"
  },
  "engagement.care_notes": {
    "client": true,
    "description": "Anotações de atendimento, consentimento e ficha do consumidor (spec 020); desligada até a liberação gradual",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-12-31",
    "spec": "020"
  },
  "engagement.reviews": {
    "client": true,
    "description": "Avaliações de atendimentos (spec 016); desligada até a liberação gradual",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-12-31",
    "spec": "016"
  },
  "notification.enabled": {
    "client": true,
    "description": "Notificações multicanal (spec 011); desligada até a liberação gradual",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-10-31",
    "spec": "011"
  },
  "notification.whatsapp": {
    "client": false,
    "description": "Canal WhatsApp Cloud API para notificações transacionais (spec 011); kill switch desligado por padrão",
    "owner": "sre",
    "type": "kill_switch",
    "safe_value": false,
    "remove_by": "2027-10-31",
    "spec": "011"
  },
  "payments.checkout_kill": {
    "client": true,
    "description": "Interruptor de emergência do checkout (desligar para parar pagamentos em todos os tenants)",
    "owner": "sre",
    "type": "kill_switch",
    "safe_value": true,
    "spec": "012"
  },
  "payments.enabled": {
    "client": true,
    "description": "Pagamentos e split (spec 012); desligada até a liberação gradual",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-12-31",
    "spec": "012"
  },
  "platform.example_banner": {
    "client": true,
    "description": "Faixa de exemplo nas superfícies para validar a propagação das flags por tenant",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-03-31",
    "spec": "004"
  },
  "scheduling.appointments": {
    "client": true,
    "description": "Agendamentos e ciclo de vida (spec 009); desligada até a liberação gradual",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-09-30",
    "spec": "009"
  },
  "scheduling.engine": {
    "client": true,
    "description": "Motor de agenda e disponibilidade (spec 008); desligada até a liberação gradual",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-09-30",
    "spec": "008"
  },
  "scheduling.idle": {
    "client": true,
    "description": "Horário ocioso e ofertas com desconto (spec 014); desligada até a liberação gradual",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-12-31",
    "spec": "014"
  },
  "scheduling.policy": {
    "client": true,
    "description": "Política de cancelamento, no-show, abono e contestação (spec 010); desligada até a liberação gradual",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-09-30",
    "spec": "010"
  },
  "scheduling.series": {
    "client": true,
    "description": "Séries recorrentes (spec 013); desligada até a liberação gradual",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-09-30",
    "spec": "013"
  },
  "scheduling.waitlist": {
    "client": true,
    "description": "Fila de espera (spec 014); desligada até a liberação gradual",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-12-31",
    "spec": "014"
  },
  "tenancy.business_onboarding": {
    "client": true,
    "description": "Onboarding self-service de negócio e página pública do estabelecimento (spec 005); desligada até a liberação gradual",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-06-30",
    "spec": "005"
  },
  "workforce.enabled": {
    "client": true,
    "description": "Equipe, escalas, folgas, trocas e comissão (spec 007); desligada até a liberação gradual",
    "owner": "sre",
    "type": "release",
    "safe_value": false,
    "remove_by": "2027-09-30",
    "spec": "007"
  }
};
