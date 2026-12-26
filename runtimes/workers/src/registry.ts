import type { DomainModule } from '@koovela/platform-runtime';

/** Todos os domínios conhecidos. O processo carrega só os de KOOVELA_DOMAINS (D44). */
export const registry: Record<string, () => Promise<DomainModule>> = {
  platform: async () => (await import('@koovela/svc-platform')).domainModule,
  tenancy: async () => (await import('@koovela/svc-tenancy')).domainModule,
  identity: async () => (await import('@koovela/svc-identity')).domainModule,
  backoffice: async () => (await import('@koovela/svc-backoffice')).domainModule,
  catalog: async () => (await import('@koovela/svc-catalog')).domainModule,
  workforce: async () => (await import('@koovela/svc-workforce')).domainModule,
  scheduling: async () => (await import('@koovela/svc-scheduling')).domainModule,
  notification: async () => (await import('@koovela/svc-notification')).domainModule,
  payments: async () => (await import('@koovela/svc-payments')).domainModule,
  engagement: async () => (await import('@koovela/svc-engagement')).domainModule,
};
