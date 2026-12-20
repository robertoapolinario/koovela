/**
 * Lossless encoding of actor identifiers into `CHAR(26)` columns (`payments_fee_config_version.approved_by_*`)
 * without altering the locked global schema in `koovela_platform` (spec 012 T013, REQ-PAG-044).
 *
 * - 128-bit UUIDs (`8-4-4-4-12`, 36 chars) ↔ 26-char Crockford Base32 (`[0-7][0-9A-HJKMNP-TV-Z]{25}`).
 * - Empty string `''` stays `''` (used to mark pending second approval).
 * - Non-UUID short IDs (`<= 26` chars) stay unchanged.
 */

const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENCODED_UUID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const MAX_CHAR_LEN = 26;

const DECODE_MAP: ReadonlyMap<string, bigint> = new Map(
  CROCKFORD_ALPHABET.split('').map((ch, idx) => [ch, BigInt(idx)]),
);

export function encodeActorRef(actorId: string): string {
  if (actorId === '') {
    return '';
  }

  if (UUID_RE.test(actorId)) {
    const hex = actorId.replace(/-/g, '').toLowerCase();
    let value = BigInt(`0x${hex}`);
    const chars = new Array<string>(MAX_CHAR_LEN);
    for (let i = MAX_CHAR_LEN - 1; i >= 0; i -= 1) {
      chars[i] = CROCKFORD_ALPHABET[Number(value & 31n)]!;
      value >>= 5n;
    }
    return chars.join('');
  }

  if (actorId.length <= MAX_CHAR_LEN) {
    return actorId;
  }

  throw new RangeError(
    `Actor reference must be a 36-char UUID or at most ${MAX_CHAR_LEN} chars (got ${actorId.length})`,
  );
}

export function decodeActorRef(stored: string): string {
  if (stored === '') {
    return '';
  }

  if (ENCODED_UUID_RE.test(stored)) {
    let value = 0n;
    for (let i = 0; i < stored.length; i += 1) {
      const digit = DECODE_MAP.get(stored[i]!);
      if (digit === undefined) {
        return stored;
      }
      value = (value << 5n) | digit;
    }
    const hex = value.toString(16).padStart(32, '0');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  }

  return stored;
}
