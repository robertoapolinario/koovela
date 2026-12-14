export interface OwnerDigestBranchConfig {
  tenantId: string;
  branchId: string;
  branchName: string;
  timezone: string;
  ownerEmail: string;
  ownerDailyDigest: boolean;
  /** Hora local da filial (0-23) para envio do resumo; padrão 20h. */
  digestHour?: number;
}

export interface OwnerDigestSummary {
  appointmentsCount: number;
  cancelledCount: number;
  noShowCount: number;
  revenueCents: bigint;
}

export interface OwnerDigestEmailSender {
  sendDigestEmail(to: string, subject: string, body: string): Promise<void>;
}

function getLocalHour(date: Date, timezone: string): number {
  const formatted = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: 'numeric',
    hour12: false,
  }).format(date);
  return Number.parseInt(formatted, 10) % 24;
}

/**
 * E-mail diário ao Proprietário por fuso da filial (T044, REQ-NOT-052).
 * Só envia quando `ownerDailyDigest === true` e a hora local da filial corresponde à hora configurada.
 */
export async function runOwnerDailyDigest(
  branches: readonly OwnerDigestBranchConfig[],
  getSummary: (tenantId: string, branchId: string) => Promise<OwnerDigestSummary>,
  sender: OwnerDigestEmailSender,
  now: Date = new Date(),
): Promise<{ sentBranchIds: string[]; skippedBranchIds: string[] }> {
  const sentBranchIds: string[] = [];
  const skippedBranchIds: string[] = [];

  for (const branch of branches) {
    if (!branch.ownerDailyDigest) {
      skippedBranchIds.push(branch.branchId);
      continue;
    }

    const targetHour = branch.digestHour ?? 20;
    const localHour = getLocalHour(now, branch.timezone);
    if (localHour !== targetHour) {
      skippedBranchIds.push(branch.branchId);
      continue;
    }

    const summary = await getSummary(branch.tenantId, branch.branchId);
    const subject = `Resumo diário — ${branch.branchName}`;
    const whole = summary.revenueCents / 100n;
    const cents = (summary.revenueCents % 100n).toString().padStart(2, '0');
    const revenueBrl = `${whole},${cents}`;
    const body = [
      `Resumo do dia em ${branch.branchName}:`,
      `- Atendimentos: ${summary.appointmentsCount}`,
      `- Cancelamentos: ${summary.cancelledCount}`,
      `- Não comparecimentos: ${summary.noShowCount}`,
      `- Receita bruta: R$ ${revenueBrl}`,
    ].join('\n');

    await sender.sendDigestEmail(branch.ownerEmail, subject, body);
    sentBranchIds.push(branch.branchId);
  }

  return { sentBranchIds, skippedBranchIds };
}
