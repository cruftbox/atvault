// Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md.
import { NSID_DOCUMENT, NSID_INFO, SPACE_TYPE } from '../model/nsids'

/**
 * Space access scope, per the spec's grammar:
 *
 *   space:<spaceType>[?authority=<did>][&skey=<skey>][&collection=<nsid>...][&action=<action>...][&manage=<op>...]
 *
 * Every omission here is deliberate, because the defaults are what we want:
 *
 * - `authority` defaults to `self`, the user's own DID, which is exactly a
 *   personal vault. `authority=*` would reach spaces anchored on anyone, and the
 *   spec asks consent screens to show a prominent warning for it. Shared spaces
 *   under someone else's authority will need it; a personal vault does not.
 * - `skey` already defaults to `*`, so naming it adds nothing.
 * - `action` omitted grants read, create, update and delete. There is no `*`
 *   value for it — the allowed values are read_self, read, create, update and
 *   delete, so a wildcard is simply invalid.
 *
 * `collection` must be stated. It would otherwise default to the `collections`
 * declared by the space type declaration, and that default is resolved by the
 * authorization server at grant time.
 *
 * `manage` governs the spaces themselves rather than their records, is empty by
 * default, and takes verbs rather than a wildcard. `create` is what lets the
 * plugin make a vault at all. `update` is deliberately not asked for: it would
 * also authorise adding and removing members, and nothing here administers a
 * space.
 */
export const SPACE_SCOPE =
	`space:${SPACE_TYPE}?collection=${NSID_DOCUMENT}&collection=${NSID_INFO}&manage=create`

export const SCOPE = `atproto transition:generic ${SPACE_SCOPE}`

/** The action name in `obsidian://atvault-auth?...`. */
export const OBSIDIAN_AUTH_ACTION = 'atvault-auth'

/**
 * Handle resolution normally uses DNS or a well-known file on the user's own
 * domain, neither of which a webview can reach — DNS is unavailable and the
 * well-known lookup is cross-origin. Delegating to an XRPC resolver is the
 * standard workaround, at the cost of that service seeing which handles we look
 * up.
 */
export const HANDLE_RESOLVER = 'https://public.api.bsky.app'

export interface ClientIdentity {
	clientId: string
	redirectUri: string
}

/**
 * Production identity: atproto identifies a client by an HTTPS URL serving its
 * metadata, and a plugin has no URL of its own. The flow lands on a static page
 * we host, which bounces to Obsidian's protocol handler.
 *
 * Deploy `public/` as-is: its layout is the layout that gets served, here and
 * for the development client, so there is one arrangement to get right rather
 * than two. The redirect names the file directly rather than an extensionless
 * path, so any static host serves it without a rewrite rule — and a redirect URI
 * that does not match exactly is refused by the authorization server.
 */
export const HOSTED: ClientIdentity = {
	clientId: 'https://cruftbox.com/atvault/oauth/client-metadata.json',
	redirectUri: 'https://cruftbox.com/atvault/oauth/callback.html',
}

/**
 * Development identity, using the spec's localhost exception: an authorization
 * server generates virtual client metadata for a `http://localhost/` client_id
 * instead of fetching a document, so no domain and no hosting are needed.
 *
 * Redirect URIs must be loopback IPs — `localhost` as a hostname is not
 * permitted, only `127.0.0.1` and `[::1]`. Ports are ignored when matching.
 *
 * Support is "encouraged but optional", so a PDS may refuse it.
 */
export function loopback(port: number): ClientIdentity {
	const redirectUri = `http://127.0.0.1:${port}/oauth/callback.html`
	const params = new URLSearchParams({ redirect_uri: redirectUri, scope: SCOPE })
	return { clientId: `http://localhost/?${params.toString()}`, redirectUri }
}
