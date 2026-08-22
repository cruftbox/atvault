import documentSchema from '../../lexicons/blog/brookie/vault/document.json'
import infoSchema from '../../lexicons/blog/brookie/vault/info.json'
import spaceSchema from '../../lexicons/blog/brookie/vault/space.json'
import { NSID_DOCUMENT, NSID_INFO, SPACE_TYPE } from './nsids'

export const LEXICON_COLLECTION = 'com.atproto.lexicon.schema'

/** The schemas this project defines, keyed by the NSID each is published under. */
export const LEXICONS: Record<string, unknown> = {
	[SPACE_TYPE]: spaceSchema,
	[NSID_DOCUMENT]: documentSchema,
	[NSID_INFO]: infoSchema,
}

/**
 * The domain that must carry the DNS record, derived the way a resolver derives
 * it: drop the NSID's final segment, reverse what remains.
 *
 * `blog.brookie.vault.space` → `vault.brookie.blog`.
 */
export function lexiconAuthorityDomain(nsid: string): string {
	return nsid.split('.').slice(0, -1).reverse().join('.')
}

/** The exact DNS record a resolver looks for. */
export function requiredDnsRecord(nsid: string, did: string): { name: string; type: 'TXT'; value: string } {
	return { name: `_lexicon.${lexiconAuthorityDomain(nsid)}`, type: 'TXT', value: `did=${did}` }
}
