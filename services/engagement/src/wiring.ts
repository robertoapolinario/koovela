import { loadKeys } from '@koovela/platform-config';
import { httpPorts, type EngagementPorts } from './clients/ports.ts';

let gatewayToken: string | undefined;
/** Sem a credencial do gateway, nenhum ator é aceito (falha fechada). */
export const gatewayTokenFromConfig = (): string | undefined => (gatewayToken ??= loadKeys(['GATEWAY_SERVICE_TOKEN']).GATEWAY_SERVICE_TOKEN || undefined);

let ports: EngagementPorts | undefined;
export function portsFromConfig(): EngagementPorts {
  if (ports) return ports;
  const cfg = loadKeys(['CORE_URL', 'IDENTITY_SERVICE_TOKEN', 'TENANCY_SERVICE_TOKEN']);
  ports = httpPorts({ baseUrl: cfg.CORE_URL, tokens: { identity: cfg.IDENTITY_SERVICE_TOKEN, tenancy: cfg.TENANCY_SERVICE_TOKEN } });
  return ports;
}
