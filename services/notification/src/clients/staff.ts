/** Quem da equipe recebe um aviso (spec 016, REQ-AVA-021). Nome e e-mail só passam pelo envio. */
export interface StaffContact {
  readonly person_id: string;
  readonly role: 'owner' | 'manager' | 'professional';
  readonly name: string;
  readonly email: string;
}

export interface StaffAudience {
  readonly tenantId: string;
  readonly branchId: string;
  readonly professionalId: string | null;
}

export interface StaffPort {
  /** Proprietários, Gerentes que alcançam a filial e o colaborador do atendimento, uma vez cada. */
  recipients(audience: StaffAudience): Promise<readonly StaffContact[]>;
}

export interface HttpStaffOptions {
  readonly baseUrl: string;
  readonly tokens: { readonly identity?: string | undefined; readonly workforce?: string | undefined };
  readonly fetch?: typeof fetch | undefined;
}

export function httpStaff(opts: HttpStaffOptions): StaffPort {
  const f = opts.fetch ?? fetch;
  async function call<T>(service: keyof HttpStaffOptions['tokens'], path: string, init: RequestInit): Promise<T | null> {
    const token = opts.tokens[service];
    if (!token) throw new Error(`credencial de serviço ausente: ${service}`);
    const res = await f(`${opts.baseUrl}${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${service} respondeu ${res.status}`);
    return (await res.json()) as T;
  }
  return {
    async recipients({ tenantId, branchId, professionalId }) {
      const professional = professionalId
        ? await call<{ person_id?: string | null }>('workforce', `/v1/internal/workforce/professionals/${professionalId}`, { headers: { 'x-tenant-id': tenantId } })
        : null;
      const found = await call<{ items: StaffContact[] }>('identity', '/v1/internal/identity/staff/contacts', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenant_id: tenantId, branch_id: branchId, person_id: professional?.person_id ?? null }),
      });
      if (!found) throw new Error('identity não respondeu quem recebe o aviso');
      return found.items;
    },
  };
}
