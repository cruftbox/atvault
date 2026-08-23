import type { OAuthUserAgent } from '@atcute/oauth-browser-client'
import { PublicRepoBackend } from './public-repo'
import { SpacesBackend } from './spaces'
import type { SpaceBackend } from './types'

/**
 * Where a vault's notes go.
 *
 * Both cases are named. There is deliberately no "unset" here: a vault with
 * nowhere chosen must not reach this function at all, because the obvious
 * default for a missing space is a public repo, and defaulting someone's
 * private notes into world-readable records is not a thing to do by omission.
 */
export type Storage =
	| { kind: 'space'; uri: string }
	/** Plain records in the user's own repo. World-readable by anyone with the
	 *  DID, and the only thing that works on every PDS today. */
	| { kind: 'public' }

export function backendFor(agent: OAuthUserAgent, did: string, storage: Storage): SpaceBackend {
	return storage.kind === 'space'
		? new SpacesBackend(agent, did, storage.uri)
		: new PublicRepoBackend(agent, did)
}

/** What the settings describe, or null when nothing has been chosen yet. */
export function storageFor(spaceUri: string | null, publicRepo: boolean): Storage | null {
	if (spaceUri) return { kind: 'space', uri: spaceUri }
	if (publicRepo) return { kind: 'public' }
	return null
}
