const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

function base32(bytes: Uint8Array): string {
	let bits = 0
	let value = 0
	let out = ''
	for (const b of bytes) {
		value = (value << 8) | b
		bits += 8
		while (bits >= 5) {
			out += BASE32[(value >>> (bits - 5)) & 31]
			bits -= 5
		}
	}
	if (bits > 0) out += BASE32[(value << (5 - bits)) & 31]
	return out
}

/**
 * The CID atproto gives a blob of these bytes: CIDv1, raw codec, sha-256.
 *
 * Computing it locally is what lets a binary file be compared against its
 * published blob without downloading anything. Text documents can be compared
 * by content and merged line by line; an image cannot, so identity is the only
 * question worth asking about it.
 */
export async function blobCid(bytes: Uint8Array): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))
	const cid = new Uint8Array(4 + digest.length)
	cid[0] = 0x01 // CIDv1
	cid[1] = 0x55 // raw codec
	cid[2] = 0x12 // sha2-256
	cid[3] = digest.length
	cid.set(digest, 4)
	return `b${base32(cid)}`
}
