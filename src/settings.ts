// Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md.
import { emptyState, type SyncState } from './sync/state'

export interface AtVaultSettings {
	/** DID of the signed-in account, or null. Tokens live in the OAuth client's
	 *  own storage — never here. */
	did: string | null
	handle: string | null
	/** Space this vault is bound to, as `at:space/{did}/{type}/{skey}` (the beta space-ref form). */
	spaceUri: string | null
	/**
	 * Publish to the user's public repo instead of a space, having been asked.
	 *
	 * Separate from `spaceUri` being null, which means nothing has been chosen.
	 * Collapsing the two would make world-readable notes the default for anyone
	 * who signs in and does not immediately pick a space, which for a vault of
	 * existing notes is the worst thing this plugin could do.
	 */
	publicRepo: boolean
	/** Which client is speaking, for conflict-copy names. */
	deviceName: string
	/**
	 * Complete handles against a public directory while signing in.
	 *
	 * The one outbound call this plugin makes that it does not need. It sends
	 * what is typed into the handle field to a third party, so it is worth being
	 * able to turn off, and worth saying so.
	 */
	handleSuggestions: boolean
	/** Use the spec's localhost exception instead of the hosted client document,
	 *  so sign-in works without a domain. */
	devLoopback: boolean
	devLoopbackPort: number
	syncState: SyncState
}

export const DEFAULT_SETTINGS: AtVaultSettings = {
	did: null,
	handle: null,
	spaceUri: null,
	publicRepo: false,
	handleSuggestions: true,
	deviceName: 'this device',
	devLoopback: false,
	devLoopbackPort: 8765,
	syncState: emptyState(),
}
