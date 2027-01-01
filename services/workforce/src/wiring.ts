import { loadKeys } from '@koovela/platform-config';
import { defaultPorts, httpAcceptedInvitations, type AcceptedInvitationsPort, type WorkforcePorts } from './ports.ts';

/** Portas do processo `workers`: as mesmas da API, no endereço do `core`. */
let ports: WorkforcePorts | undefined;
export function portsFromConfig(): WorkforcePorts {
  if (ports) return ports;
  const cfg = loadKeys(['CORE_URL', 'TENANCY_SERVICE_TOKEN']);
  ports = defaultPorts({ coreBaseUrl: cfg.CORE_URL, tenancyToken: () => cfg.TENANCY_SERVICE_TOKEN, identityToken: () => loadKeys(['IDENTITY_SERVICE_TOKEN']).IDENTITY_SERVICE_TOKEN });
  return ports;
}

let accepted: AcceptedInvitationsPort | undefined;
export function acceptedInvitationsFromConfig(): AcceptedInvitationsPort {
  if (accepted) return accepted;
  const cfg = loadKeys(['CORE_URL', 'IDENTITY_SERVICE_TOKEN']);
  accepted = httpAcceptedInvitations({ baseUrl: cfg.CORE_URL, token: cfg.IDENTITY_SERVICE_TOKEN });
  return accepted;
}
