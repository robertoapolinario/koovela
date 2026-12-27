import { loadKeys } from '@koovela/platform-config';
import { httpPorts, type EngagementPorts, type StorefrontPort } from './clients/ports.ts';
import { httpOwnProfessional, type OwnProfessionalPort } from './clients/workforce.ts';

let gatewayToken: string | undefined;
/** Sem a credencial do gateway, nenhum ator é aceito (falha fechada). */
export const gatewayTokenFromConfig = (): string | undefined => (gatewayToken ??= loadKeys(['GATEWAY_SERVICE_TOKEN']).GATEWAY_SERVICE_TOKEN || undefined);

let serviceToken: string | undefined;
/** Credencial de quem consulta `/v1/internal/ratings`; sem ela, a rota recusa tudo. */
export const serviceTokenFromConfig = (): string | undefined => (serviceToken ??= loadKeys(['ENGAGEMENT_SERVICE_TOKEN']).ENGAGEMENT_SERVICE_TOKEN || undefined);

type Ports = EngagementPorts & StorefrontPort;
let ports: Ports | undefined;
export function portsFromConfig(): Ports {
  if (ports) return ports;
  const cfg = loadKeys(['CORE_URL', 'IDENTITY_SERVICE_TOKEN', 'TENANCY_SERVICE_TOKEN']);
  ports = httpPorts({ baseUrl: cfg.CORE_URL, tokens: { identity: cfg.IDENTITY_SERVICE_TOKEN, tenancy: cfg.TENANCY_SERVICE_TOKEN } });
  return ports;
}

let team: OwnProfessionalPort | undefined;
export const teamFromConfig = (): OwnProfessionalPort => (team ??= httpOwnProfessional({ baseUrl: loadKeys(['CORE_URL']).CORE_URL }));
