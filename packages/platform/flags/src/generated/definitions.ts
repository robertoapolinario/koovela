// Gerado por `pnpm flags:generate` de packages/contracts/flags/flags.yaml. Não edite.
import type { FlagDefinition } from '../types.ts';

export const FLAG_KEYS = ["payments.checkout_kill","platform.example_banner"] as const;
export type FlagKey = (typeof FLAG_KEYS)[number];
export const DEFINITIONS: Readonly<Record<FlagKey, FlagDefinition>> = {
  "payments.checkout_kill": {
    "client": true,
    "description": "Interruptor de emergência do checkout (desligar para parar pagamentos em todos os tenants)",
    "owner": "sre",
    "type": "kill_switch",
    "safe_value": true,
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
  }
};
