/** Preço com desconto em centavos, arredondado para baixo (REQ-FIL-033). */
export function discountedCents(fullCents: bigint, discountBps: number): bigint {
  return (fullCents * BigInt(10_000 - discountBps)) / 10_000n;
}

/**
 * Preço congelado no aceite (T030): o que a oferta prometeu, ou o preço cheio se ele caiu abaixo disso nesse meio-tempo.
 * O desconto é a diferença para o preço cheio.
 */
export function frozenIdlePrice(fullCents: bigint, offeredCents: bigint): { readonly netCents: bigint; readonly discountCents: bigint } {
  const netCents = offeredCents < fullCents ? offeredCents : fullCents;
  return { netCents, discountCents: fullCents - netCents };
}
