const S32 = '234567abcdefghijklmnopqrstuvwxyz'

function s32encode(n: bigint): string {
  let out = ''
  let v = n
  while (v > 0n) {
    out = S32[Number(v % 32n)] + out
    v = v / 32n
  }
  return out
}

// A per-session clock identifier, as atproto TIDs specify. Random rather than
// derived from anything stable: two devices generating a TID in the same
// microsecond must not collide.
const CLOCK_ID = BigInt(crypto.getRandomValues(new Uint32Array(1))[0]! & 0x3ff)

let lastMicros = 0n

/**
 * Mint a TID: 13 chars of sortable base32.
 *
 * This is a document's identity, and it never changes. Paths are a mutable
 * field on the record — that is what makes a rename a one-field update instead
 * of a delete-and-recreate that severs every link pointing at it.
 */
export function mintTid(nowMs: number = Date.now()): string {
  let micros = BigInt(nowMs) * 1000n
  if (micros <= lastMicros) micros = lastMicros + 1n
  lastMicros = micros

  const n = (micros << 10n) | CLOCK_ID
  return s32encode(n).padStart(13, '2')
}

const TID_RE = /^[234567abcdefghijklmnopqrstuvwxyz]{13}$/
export function isTid(s: string): boolean {
  return TID_RE.test(s)
}
