// Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md.
import documentSchema from '../../lexicons/com/cruftbox/vault/document.json'
import infoSchema from '../../lexicons/com/cruftbox/vault/info.json'
import spaceSchema from '../../lexicons/com/cruftbox/vault/space.json'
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
 * `com.cruftbox.vault.space` → `vault.cruftbox.com`.
 */
export function lexiconAuthorityDomain(nsid: string): string {
	return nsid.split('.').slice(0, -1).reverse().join('.')
}

/** The exact DNS record a resolver looks for. */
export function requiredDnsRecord(nsid: string, did: string): { name: string; type: 'TXT'; value: string } {
	return { name: `_lexicon.${lexiconAuthorityDomain(nsid)}`, type: 'TXT', value: `did=${did}` }
}
