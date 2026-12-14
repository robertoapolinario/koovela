export interface IsolationCase {
  name: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  ownerTenantId: string;
  requesterTenantId: string;
  expectedStatus: 404;
}

/**
 * Casos de isolamento de tenant para o domínio de notificações (T052, REQ-NOT-070, CONST II).
 * Recursos de outro tenant devem responder 404 (nunca 403).
 */
export const NOTIFICATION_ISOLATION_CASES: readonly IsolationCase[] = [
  {
    name: 'notification message from another tenant returns 404',
    method: 'GET',
    path: '/v1/tenant/notifications/msg-tenant-a',
    ownerTenantId: 'tenant-a',
    requesterTenantId: 'tenant-b',
    expectedStatus: 404,
  },
  {
    name: 'notification delivery from another tenant returns 404',
    method: 'GET',
    path: '/v1/tenant/deliveries/del-tenant-a',
    ownerTenantId: 'tenant-a',
    requesterTenantId: 'tenant-b',
    expectedStatus: 404,
  },
  {
    name: 'manage link from another tenant returns 404',
    method: 'GET',
    path: '/v1/a/link-tenant-a',
    ownerTenantId: 'tenant-a',
    requesterTenantId: 'tenant-b',
    expectedStatus: 404,
  },
];
