// Type-only: this registers the com.atproto.* lexicons in atcute's ambient
// registry so string-form calls typecheck. The string form does no runtime
// validation, so importing it for value would bundle every lexicon for nothing.
import type {} from '@atcute/atproto'
import { Client } from '@atcute/client'
import type { OAuthUserAgent } from '@atcute/oauth-browser-client'
import type { BlobRef, DocumentRecord, RemoteDoc } from '../model/document'
import { NSID_DOCUMENT } from '../model/nsids'
import { mapWrites, paginate, pullByRevision } from './spine'
import type { PullResult, SpaceBackend, WriteOp, WriteResult } from './types'

/** The lexicon this adapter speaks. Kept here, not in the spine. */
const APPLY_WRITES = 'com.atproto.repo.applyWrites'

/**
 * Documents as ordinary records in the user's own repo.
 *
 * Everything here is world-readable — this is the backend that works on every
 * PDS today, before Spaces reach general availability, and it is what makes the
 * "send someone a link and they see your notes" demo possible at all. The
 * Spaces backend implements the same port with an access perimeter.
 */
export class PublicRepoBackend implements SpaceBackend {
	readonly canWrite = true
	private readonly rpc: Client

	constructor(agent: OAuthUserAgent, private readonly did: string) {
		this.rpc = new Client({ handler: agent })
	}

	async list(): Promise<RemoteDoc[]> {
		return paginate(async (cursor) => {
			const { ok, data } = await this.rpc.get('com.atproto.repo.listRecords', {
				params: { repo: this.did as never, collection: NSID_DOCUMENT as never, limit: 100, cursor },
			})
			if (!ok) throw new Error(`listRecords failed: ${JSON.stringify(data)}`)

			return {
				cursor: data.cursor,
				items: data.records.map((rec) => ({
					rkey: rec.uri.split('/').pop()!,
					cid: rec.cid,
					record: rec.value as unknown as DocumentRecord,
				})),
			}
		})
	}

	async getRecord(rkey: string): Promise<RemoteDoc | undefined> {
		const { ok, data } = await this.rpc.get('com.atproto.repo.getRecord', {
			params: { repo: this.did as never, collection: NSID_DOCUMENT as never, rkey: rkey as never },
		})
		if (!ok) return undefined
		return { rkey, cid: data.cid ?? '', record: data.value as unknown as DocumentRecord }
	}

	// No metadata-only listing: com.atproto.repo.listRecords always inlines
	// values, so `listMeta` is deliberately absent and the engine falls back.

	/**
	 * A plain repo exposes no cheap operation log — reading one means fetching
	 * and parsing a CAR diff, which is a lot of bundle for a first version. So we
	 * poll the repo's revision, which is tiny, and only when it moves do we ask
	 * the engine to re-derive from full state. Correct, and cheap while idle.
	 */
	async pull(cursor: string | null): Promise<PullResult> {
		const { ok, data } = await this.rpc.get('com.atproto.sync.getLatestCommit', {
			params: { did: this.did as never },
		})
		if (!ok) throw new Error(`getLatestCommit failed: ${JSON.stringify(data)}`)

		return pullByRevision(cursor, data.rev)
	}

	/**
	 * One commit per batch, guarded by `swapCommit`.
	 *
	 * `applyWrites` has no per-record CAS — only `putRecord` does — so the whole
	 * batch is conditioned on the repo revision we read a moment ago. That is
	 * stricter than necessary: an unrelated concurrent write fails the batch. It
	 * is never wrong, though, and a rejected batch simply comes back through
	 * reconciliation as a divergence to merge, which is exactly the path that
	 * already exists.
	 */
	async applyWrites(ops: WriteOp[]): Promise<WriteResult[]> {
		if (ops.length === 0) return []

		const head = await this.rpc.get('com.atproto.sync.getLatestCommit', {
			params: { did: this.did as never },
		})
		if (!head.ok) throw new Error('could not read repo head before writing')

		const writes = mapWrites(ops, APPLY_WRITES, NSID_DOCUMENT)

		const res = await this.rpc.post('com.atproto.repo.applyWrites', {
			input: { repo: this.did as never, writes: writes as never, swapCommit: head.data.cid },
		})

		if (!res.ok) {
			const reason = /InvalidSwap|swapCommit/i.test(JSON.stringify(res.data)) ? 'cas-mismatch' : 'error'
			return ops.map((op) => ({ rkey: op.rkey, ok: false, reason, message: JSON.stringify(res.data).slice(0, 200) }))
		}

		// applyWrites returns per-write results in order, carrying the new CIDs.
		const results = (res.data as { results?: { cid?: string }[] }).results ?? []
		return ops.map((op, i) => ({ rkey: op.rkey, ok: true, cid: results[i]?.cid ?? '' }))
	}

	async putBlob(data: Uint8Array, mimeType: string): Promise<BlobRef> {
		const res = await this.rpc.post('com.atproto.repo.uploadBlob', {
			input: new Blob([data as BlobPart], { type: mimeType }) as never,
		})
		if (!res.ok) throw new Error(`uploadBlob failed: ${JSON.stringify(res.data)}`)
		return (res.data as { blob: BlobRef }).blob
	}

	async getBlob(cid: string): Promise<Uint8Array> {
		const res = await this.rpc.get('com.atproto.sync.getBlob', {
			params: { did: this.did as never, cid: cid as never },
			as: 'blob',
		})
		if (!res.ok) throw new Error(`getBlob failed: ${JSON.stringify(res.data)}`)
		return new Uint8Array(await (res.data as Blob).arrayBuffer())
	}
}
