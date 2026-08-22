import {
	CompositeDidDocumentResolver,
	LocalActorResolver,
	PlcDidDocumentResolver,
	WebDidDocumentResolver,
	XrpcHandleResolver,
} from '@atcute/identity-resolver'
import {
	configureOAuth,
	createAuthorizationUrl,
	deleteStoredSession,
	finalizeAuthorization,
	getSession,
	OAuthUserAgent,
	type Session,
} from '@atcute/oauth-browser-client'
import type { ActorIdentifier, Did } from '@atcute/lexicons'
import { HANDLE_RESOLVER, SCOPE, type ClientIdentity } from './config'

let configuredAs: string | null = null

/**
 * DPoP proofs, PKCE, PAR, nonce handshakes and refresh all live in the library.
 * That is deliberate: it is security-critical code with a specified handshake,
 * and a hand-rolled copy is a liability we would own forever.
 *
 * The identity is a parameter because the same plugin runs against a hosted
 * client document in production and the localhost exception in development.
 */
export function configure(identity: ClientIdentity): void {
	if (configuredAs === identity.clientId) return
	configureOAuth({
		metadata: { client_id: identity.clientId, redirect_uri: identity.redirectUri },
		identityResolver: new LocalActorResolver({
			handleResolver: new XrpcHandleResolver({ serviceUrl: HANDLE_RESOLVER }),
			didDocumentResolver: new CompositeDidDocumentResolver({
				methods: { plc: new PlcDidDocumentResolver(), web: new WebDidDocumentResolver() },
			}),
		}),
	})
	configuredAs = identity.clientId
}

/** Returns a URL to open in the system browser — never in Obsidian's own window. */
export async function beginLogin(identity: ClientIdentity, identifier: string): Promise<string> {
	configure(identity)
	const url = await createAuthorizationUrl({
		target: { type: 'account', identifier: identifier.replace(/^@/, '').trim() as ActorIdentifier },
		scope: SCOPE,
	})
	return url.toString()
}

/** Params arrive from the `obsidian://` callback rather than a page load. */
export async function completeLogin(identity: ClientIdentity, params: URLSearchParams): Promise<{ did: string; agent: OAuthUserAgent; scope: string }> {
	configure(identity)
	const { session } = await finalizeAuthorization(params)
	return { did: session.info.sub, agent: new OAuthUserAgent(session), scope: grantedScope(session) }
}

/**
 * What the server actually granted, which is not always what was asked for and
 * is not always what the consent screen showed — an authorization server may
 * simply have no way to describe a scope type its UI predates.
 */
export function grantedScope(session: { token?: { scope?: string } }): string {
	return session.token?.scope ?? ''
}

export async function sessionScope(identity: ClientIdentity, did: string): Promise<string> {
	configure(identity)
	return grantedScope(await getSession(did as Did, { allowStale: true }))
}

export async function resumeLogin(identity: ClientIdentity, did: string): Promise<OAuthUserAgent> {
	configure(identity)
	const session: Session = await getSession(did as Did, { allowStale: true })
	return new OAuthUserAgent(session)
}

export async function signOut(identity: ClientIdentity, did: string): Promise<void> {
	configure(identity)
	try {
		const agent = await resumeLogin(identity, did)
		await agent.signOut()
	} catch {
		deleteStoredSession(did as Did)
	}
}
