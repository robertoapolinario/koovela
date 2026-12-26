/** Converte entrada em reais (ex.: "100,50", "1.234,56", "100.50") para centavos em bigint sem ponto flutuante. */
export function parseBrlToCents(raw: string): bigint | null {
  const cleaned = raw.trim().replace(/^R\$\s*/i, '').trim();
  if (!cleaned) return null;
  let normalized = cleaned;
  if (normalized.includes(',')) {
    if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{1,2}$/.test(normalized)) return null;
    normalized = normalized.replace(/\./g, '').replace(',', '.');
  } else if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
    return null;
  }
  const [wholePart = '0', fracPart = ''] = normalized.split('.');
  return BigInt(wholePart) * 100n + BigInt(fracPart.padEnd(2, '0'));
}
