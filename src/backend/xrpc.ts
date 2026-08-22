/** Anything that can perform an authenticated XRPC request — in practice the
 *  OAuth agent, which signs each one with a DPoP proof. */
export interface AuthedHandler {
	handle(pathname: string, init: RequestInit): Promise<Response>
}

/**
 * A minimal XRPC caller for lexicons no client library knows about yet.
 *
 * `com.atproto.space.*` is alpha and ships in no published lexicon package, so
 * typed clients cannot address it. Calling it directly also means an alpha that
 * changes shape costs us an edit here rather than a dependency bump.
 */
export class Xrpc {
	constructor(private readonly agent: AuthedHandler) {}

	private path(nsid: string, params?: Record<string, string | number | boolean | undefined>): string {
		const q = new URLSearchParams()
		for (const [k, v] of Object.entries(params ?? {})) if (v !== undefined) q.set(k, String(v))
		const qs = q.toString()
		return `/xrpc/${nsid}${qs ? `?${qs}` : ''}`
	}

	private async check(res: Response, nsid: string): Promise<Response> {
		if (res.ok) return res
		const text = await res.text().catch(() => '')
		throw new XrpcError(nsid, res.status, text)
	}

	async get<T>(nsid: string, params?: Record<string, string | number | boolean | undefined>): Promise<T> {
		const res = await this.check(await this.agent.handle(this.path(nsid, params), { method: 'GET' }), nsid)
		return (await res.json()) as T
	}

	async getBytes(nsid: string, params?: Record<string, string | number | boolean | undefined>): Promise<Uint8Array> {
		const res = await this.check(await this.agent.handle(this.path(nsid, params), { method: 'GET' }), nsid)
		return new Uint8Array(await res.arrayBuffer())
	}

	async post<T>(nsid: string, input: unknown): Promise<T> {
		const res = await this.check(await this.agent.handle(this.path(nsid), {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(input),
		}), nsid)
		const text = await res.text()
		return (text ? JSON.parse(text) : {}) as T
	}

	async postBytes<T>(nsid: string, data: Uint8Array, contentType: string): Promise<T> {
		const res = await this.check(await this.agent.handle(this.path(nsid), {
			method: 'POST',
			headers: { 'content-type': contentType },
			body: data as BodyInit,
		}), nsid)
		return (await res.json()) as T
	}
}

export class XrpcError extends Error {
	constructor(readonly nsid: string, readonly status: number, readonly body: string) {
		super(`${nsid} failed (${status}): ${body.slice(0, 300)}`)
		this.name = 'XrpcError'
	}
}

/**
 * Turn a server rejection into something a person can act on.
 *
 * The one that matters is `ScopeMissingError`: it means the session predates a
 * change to what this client asks for, and no amount of retrying will fix it —
 * the user has to authorise again.
 */
export function describeError(err: unknown): string {
	const message = err instanceof Error ? err.message : String(err)
	if (/ScopeMissing/i.test(message)) {
		return 'This vault needs a permission your sign-in does not include. Sign out and connect again to grant it.'
	}
	if (/AuthMissing|invalid_token|401/i.test(message)) {
		return 'Your sign-in has expired. Connect again in settings.'
	}
	return message
}
