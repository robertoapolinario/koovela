/** UUIDv7 ↔ BINARY(16), o formato de armazenamento da CONST 4.3. */
export function uuidToBin(id: string): Buffer {
  const hex = id.replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error('UUID inválido');
  return Buffer.from(hex, 'hex');
}

export function binToUuid(b: Uint8Array): string {
  const h = Buffer.from(b).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
