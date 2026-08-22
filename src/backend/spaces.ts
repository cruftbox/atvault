import type { BlobRef, DocumentRecord, RemoteDoc } from '../model/document'
import { NSID_DOCUMENT } from '../model/nsids'
import { mapWrites, paginate, pullByRevision } from './spine'
import type { DocMeta, PullResult, SpaceBackend, WriteOp, WriteResult } from './types'
import { Xrpc, type AuthedHandler } from './xrpc'

/** The lexicon this adapter speaks. Alpha, and deliberately named here rather
 *  than anywhere shared, so a change of shape stays an edit in this file. */
const APPLY_WRITES = 'com.atproto.space.applyWrites'

interface SpaceRecord {
	collection: string
	rkey: string
	cid: string
	value?: Record<string, unknown>
}

/**
 * Documents inside an atproto Space.
 *
 * A space is an access perimeter, not a container: each member writes into their
 * own repo, addressed `at://{authority}/space/{type}/{skey}/{authorDid}/…`. So
 * this backend only ever reads and writes one member's records — our own. Other
 * members' documents arrive as separate reads, which is the shape that made
 * author-scoped documents the right model rather than a limitation to design
 * around.
 */
export class SpacesBackend implements SpaceBackend {
	readonly canWrite = true
	private readonly rpc: Xrpc

	constructor(agent: AuthedHandler, private readonly did: string, private readonly space: string) {
		this.rpc = new Xrpc(agent)
	}

	async list(): Promise<RemoteDoc[]> {
		return paginate(async (cursor) => {
			const data = await this.records(cursor, false)
			return {
				cursor: data.cursor,
				// A record without a value is a record we were not shown. Skipping it
				// beats inventing an empty note.
				items: data.records
					.filter((rec) => rec.value)
					.map((rec) => ({ rkey: rec.rkey, cid: rec.cid, record: rec.value as unknown as DocumentRecord })),
			}
		})
	}

	/** `excludeValues` gives collection, rkey and cid without any record bodies. */
	async listMeta(): Promise<DocMeta[]> {
		return paginate(async (cursor) => {
			const data = await this.records(cursor, true)
			return {
				cursor: data.cursor,
				items: data.records.map((rec) => ({ rkey: rec.rkey, cid: rec.cid })),
			}
		})
	}

	private records(cursor: string | undefined, excludeValues: boolean) {
		return this.rpc.get<{ cursor?: string; records: SpaceRecord[] }>(
			'com.atproto.space.listRecords',
			{
				space: this.space,
				repo: this.did,
				collection: NSID_DOCUMENT,
				limit: 100,
				cursor,
				...(excludeValues ? { excludeValues: true } : {}),
			},
		)
	}

	async getRecord(rkey: string): Promise<RemoteDoc | undefined> {
		const data = await this.rpc.get<{ cid: string; value: Record<string, unknown> }>(
			'com.atproto.space.getRecord',
			{ space: this.space, repo: this.did, collection: NSID_DOCUMENT, rkey },
		)
		if (!data?.value) return undefined
		return { rkey, cid: data.cid, record: data.value as unknown as DocumentRecord }
	}

	/**
	 * Poll the repo revision, and re-derive from full state only when it moves.
	 *
	 * `getRepo` can return an authenticated index without record values, which
	 * would let a syncer diff and fetch only what it lacks — worth doing once
	 * vaults get large, but it means parsing CAR files.
	 */
	async pull(cursor: string | null): Promise<PullResult> {
		const { commit } = await this.rpc.get<{ commit: { rev: string } }>(
			'com.atproto.space.getLatestCommit',
			{ space: this.space, repo: this.did },
		)
		return pullByRevision(cursor, commit.rev)
	}

	/**
	 * Spaces have no compare-and-swap: `applyWrites` takes no `swapCommit` and
	 * `putRecord` takes no `swapRecord`. The server will not refuse a write that
	 * lands on top of one it has not shown us.
	 *
	 * So the never-clobber property cannot come from the protocol here, and comes
	 * from ordering instead: the engine pulls immediately before it flushes, so
	 * anything already published is merged into the local copy before that copy
	 * is written back. A remote write landing inside that window is overwritten —
	 * and since documents are author-scoped, that means the same person writing
	 * from two devices within the same second.
	 */
	async applyWrites(ops: WriteOp[]): Promise<WriteResult[]> {
		if (ops.length === 0) return []

		const writes = mapWrites(ops, APPLY_WRITES, NSID_DOCUMENT)

		try {
			const data = await this.rpc.post<{ results?: { cid?: string }[] }>(
				'com.atproto.space.applyWrites',
				{ space: this.space, repo: this.did, writes },
			)
			const results = data.results ?? []
			return ops.map((op, i) => ({ rkey: op.rkey, ok: true, cid: results[i]?.cid ?? '' }))
		} catch (err) {
			const message = (err as Error).message
			const reason = /RecordAlreadyExists/i.test(message)
				? 'cas-mismatch'
				: /RateLimit|429/i.test(message) ? 'rate-limited' : 'error'
			return ops.map((op) => ({ rkey: op.rkey, ok: false, reason, message }))
		}
	}

	/** Blobs live on the authoring repo's host and are uploaded the ordinary way;
	 *  only reading them goes through the space, which is what gates access. */
	async putBlob(data: Uint8Array, mimeType: string): Promise<BlobRef> {
		const res = await this.rpc.postBytes<{ blob: BlobRef }>('com.atproto.repo.uploadBlob', data, mimeType)
		return res.blob
	}

	async getBlob(cid: string): Promise<Uint8Array> {
		return this.rpc.getBytes('com.atproto.space.getBlob', {
			space: this.space,
			repo: this.did,
			cid,
		})
	}
}

export interface SpaceSummary { uri: string }

/** Spaces of our own type belonging to this account. */
export async function listVaultSpaces(agent: AuthedHandler, did: string, spaceType: string): Promise<SpaceSummary[]> {
	const rpc = new Xrpc(agent)
	const out: SpaceSummary[] = []
	let cursor: string | undefined
	do {
		const data = await rpc.get<{ cursor?: string; spaces: SpaceSummary[] }>(
			'com.atproto.space.listSpaces',
			{ type: spaceType, did, limit: 100, cursor },
		)
		out.push(...data.spaces)
		cursor = data.cursor
	} while (cursor)
	return out
}

/**
 * `com.atproto.simplespace` is the management implementation every PDS must
 * support, so creating a space needs no service of our own. The space *type* is
 * ours, and doubles as the OAuth consent boundary.
 */
export async function createVaultSpace(agent: AuthedHandler, spaceType: string, skey?: string): Promise<string> {
	const rpc = new Xrpc(agent)
	const res = await rpc.post<{ uri: string }>('com.atproto.simplespace.createSpace', {
		type: spaceType,
		...(skey ? { skey } : {}),
		policy: { $type: 'com.atproto.simplespace.defs#memberListPolicy' },
		appAccess: { $type: 'com.atproto.simplespace.defs#open' },
	})
	return res.uri
}
