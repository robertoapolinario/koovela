import { isIPv4, isIPv6 } from 'node:net';

/**
 * IP do registro em `VARBINARY(16)` (data-model.md `backoffice_audit_log.ip`): 4 bytes para IPv4,
 * 16 para IPv6. A forma textual canônica (a mesma na gravação e na verificação da cadeia) vem de
 * `ipFromBin`. Fora do perfil SRE, a exibição é truncada (REQ-AUD-026).
 */
export function ipToBin(ip: string | null | undefined): Buffer | null {
  if (!ip) return null;
  const v = ip.trim();
  if (isIPv4(v)) return Buffer.from(v.split('.').map(Number));
  if (isIPv6(v)) {
    const [head, tail] = v.split('::') as [string, string | undefined];
    const h = head ? head.split(':') : [];
    const t = tail !== undefined && tail !== '' ? tail.split(':') : [];
    // IPv4 embutido no final (ex.: ::ffff:1.2.3.4)
    const expand = (parts: string[]) =>
      parts.flatMap((p) => (p.includes('.') ? (() => { const b = p.split('.').map(Number); return [((b[0] ?? 0) << 8 | (b[1] ?? 0)).toString(16), ((b[2] ?? 0) << 8 | (b[3] ?? 0)).toString(16)]; })() : [p]));
    const hh = expand(h);
    const tt = expand(t);
    const groups = tail === undefined ? hh : [...hh, ...Array<string>(8 - hh.length - tt.length).fill('0'), ...tt];
    const buf = Buffer.alloc(16);
    groups.forEach((g, i) => buf.writeUInt16BE(parseInt(g || '0', 16), i * 2));
    return buf;
  }
  return null;
}

export function ipFromBin(b: Buffer | null): string | null {
  if (!b) return null;
  if (b.length === 4) return [...b].join('.');
  if (b.length === 16) {
    const groups = Array.from({ length: 8 }, (_, i) => b.readUInt16BE(i * 2).toString(16));
    return groups.join(':');
  }
  return null;
}

/** IP truncado para quem não é SRE (REQ-AUD-026): IPv4 /24 e IPv6 /48. */
export function truncateIp(ip: string | null): string | null {
  if (!ip) return null;
  if (ip.includes('.') && !ip.includes(':')) return `${ip.split('.').slice(0, 3).join('.')}.0`;
  return `${ip.split(':').slice(0, 3).join(':')}::`;
}
