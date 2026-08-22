import { emptyState, type SyncState } from './sync/state'

export interface AtVaultSettings {
	/** DID of the signed-in account, or null. Tokens live in the OAuth client's
	 *  own storage — never here. */
	did: string | null
	handle: string | null
	/** Space this vault is bound to, as `at://{did}/space/{type}/{skey}`. When
	 *  null, documents go to the public repo instead. */
	spaceUri: string | null
	/** Which client is speaking, for conflict-copy names. */
	deviceName: string
	/** Seconds of typing-idle before a batch of edits is committed. */
	idleSeconds: number
	/** The slowest atvault polls for remote changes, once a vault goes quiet.
	 *  While it is being edited, it polls considerably faster than this. */
	pollSeconds: number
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
	deviceName: 'this device',
	idleSeconds: 3,
	pollSeconds: 60,
	devLoopback: false,
	devLoopbackPort: 8765,
	syncState: emptyState(),
}
