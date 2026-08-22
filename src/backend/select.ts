import type { OAuthUserAgent } from '@atcute/oauth-browser-client'
import { PublicRepoBackend } from './public-repo'
import { SpacesBackend } from './spaces'
import type { SpaceBackend } from './types'

/**
 * Which adapter a vault gets.
 *
 * A space URI means the Spaces backend, with its access perimeter. No space
 * means plain public records in the user's own repo — world-readable, and the
 * only thing that works on every PDS today.
 */
export function backendFor(agent: OAuthUserAgent, did: string, spaceUri: string | null): SpaceBackend {
	return spaceUri ? new SpacesBackend(agent, did, spaceUri) : new PublicRepoBackend(agent, did)
}
