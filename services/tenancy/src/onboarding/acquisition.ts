/**
 * Canal de aquisição do tenant (spec 005, T072; data-model.md `tenancy_client_profile.acquisition_channel`,
 * `acquisition_ref`): gravado no cadastro e levado no evento de criação do cliente, para o CAC por canal
 * do BI (023). `acquisition_ref` é a UTM ou o código de parceiro da 038, sem dado de pessoa.
 */
export const CHANNELS = ['organic', 'qr_link', 'partner', 'sales', 'paid_ads', 'other'] as const;
export type AcquisitionChannel = (typeof CHANNELS)[number];

export function parseAcquisition(input: { readonly channel?: string | undefined; readonly ref?: string | undefined } | undefined): { channel: AcquisitionChannel; ref: string | null } {
  const channel = (CHANNELS as readonly string[]).includes(String(input?.channel)) ? (input?.channel as AcquisitionChannel) : 'organic';
  const ref = input?.ref && /^[A-Za-z0-9_.:-]{1,128}$/.test(input.ref) ? input.ref : null;
  return { channel, ref };
}
