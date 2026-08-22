import type { BlobRef, DocumentRecord, RemoteDoc } from '../model/document'
import { NSID_DOCUMENT, NSID_INFO } from '../model/nsids'
import { mapWrites, paginate, pullByRevision } from './spine'
import type { DocMeta, PullResult, SpaceBackend, WriteOp, WriteResult } from './types'
import { Xrpc, XrpcError, type AuthedHandler } from './xrpc'

/** The lexicon this adapter speaks. Alpha, and deliberately named here rather
 *  than anywhere shared, so a change of shape stays an edit in this file. */
const APPLY_WRITES = 'com.atproto.space.applyWrites'

/** One entry in a permissioned repo's operation log. */
interface RepoOp {
	rev: string
	collection: string
	rkey: string
	/** The new record CID. Absent or null for a delete — which is how a delete is
	 *  recognised, since there is no other marker. */
	cid?: string | null
	prev?: string
	/** The record's current value, inlined by default. Omitted when a later
	 *  operation in the same window superseded this path. */
	value?: Record<string, unknown>
}

/**
 * The host no longer covers the revision we asked to advance from — compacted,
 * dropped, or reset by an account migration. Ordinary, and the way back is
 * full-state recovery rather than an error.
 */
function isHistoryUnavailable(err: unknown): boolean {
	return err instanceof XrpcError && /HistoryUnavailable/i.test(err.body)
}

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
	 * Incremental sync, from the space's operation log.
	 *
	 * A space keeps a log of recent writes to each repo, which is the one thing a
	 * plain public repo cannot offer without parsing CAR diffs. So instead of
	 * asking "did the revision move" and re-deriving the whole vault when it did,
	 * we ask "what happened since this revision" and get back exactly that, with
	 * each record's current value inlined.
	 *
	 * The log is a transport optimisation, not a committed data structure: a host
	 * may compact or drop it, and it starts afresh after an account migration.
	 * Losing it is not an error condition — it is the ordinary path back to
	 * full-state recovery, which is what the caller already does on a reset.
	 */
	async pull(cursor: string | null): Promise<PullResult> {
		// Nothing to advance from. The log is a backfill window rather than the
		// repo's history, so a first sync recovers from full state instead.
		if (cursor === null) return this.recoverFromFullState()

		let ops: RepoOp[]
		let head: string | undefined
		try {
			;({ ops, head } = await this.repoOps(cursor))
		} catch (err) {
			if (!isHistoryUnavailable(err)) throw err
			return this.recoverFromFullState()
		}

		// Operations applied atomically share a rev, and one path may be touched
		// several times inside a window. The last operation for a path wins.
		const latest = new Map<string, RepoOp>()
		for (const op of ops) {
			if (op.collection !== NSID_DOCUMENT) continue
			latest.set(op.rkey, op)
		}

		const changed: RemoteDoc[] = []
		const deleted: string[] = []
		for (const op of latest.values()) {
			// A null CID is a delete; that is the only thing distinguishing one.
			if (!op.cid) { deleted.push(op.rkey); continue }
			if (op.value) {
				changed.push({ rkey: op.rkey, cid: op.cid, record: op.value as unknown as DocumentRecord })
				continue
			}
			// Value withheld. Ask for it rather than guess at it.
			const doc = await this.getRecord(op.rkey)
			if (doc) changed.push(doc)
		}

		return { cursor: head ?? cursor, changed, deleted }
	}

	private async recoverFromFullState(): Promise<PullResult> {
		const { commit } = await this.rpc.get<{ commit: { rev: string } }>(
			'com.atproto.space.getLatestCommit',
			{ space: this.space, repo: this.did },
		)
		return pullByRevision(null, commit.rev)
	}

	private async repoOps(since: string): Promise<{ ops: RepoOp[]; head?: string }> {
		let head: string | undefined
		const ops = await paginate<RepoOp>(async (cursor) => {
			const data = await this.rpc.get<{ cursor?: string; ops?: RepoOp[]; commit?: { rev: string } }>(
				'com.atproto.space.listRepoOps',
				{ space: this.space, repo: this.did, since, cursor, limit: 500 },
			)
			// The signed commit rides along only on the page carrying the last
			// available operation, and its revision is where the next pull starts.
			if (data.commit) head = data.commit.rev
			return { cursor: data.cursor, items: data.ops ?? [] }
		})
		// Falling back to the last operation's revision keeps us moving if a host
		// declines to send the commit.
		return { ops, head: head ?? ops.at(-1)?.rev }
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

/** What a vault is called, as it is stored in the space. */
export interface VaultInfo {
	name: string
	description?: string
}

/** A singleton: one name per vault, per the lexicon's `literal:self` key. */
const INFO_RKEY = 'self'

/**
 * The name a space carries, or undefined if it has not been given one.
 *
 * Read from inside the space rather than kept locally, so that a name means the
 * same thing to everyone the space is shared with, and so it survives a
 * reinstall. An unnamed space is the ordinary case, not a failure.
 */
export async function readVaultInfo(
	agent: AuthedHandler,
	did: string,
	space: string,
): Promise<VaultInfo | undefined> {
	const rpc = new Xrpc(agent)
	try {
		const data = await rpc.get<{ value?: Record<string, unknown> }>(
			'com.atproto.space.getRecord',
			{ space, repo: did, collection: NSID_INFO, rkey: INFO_RKEY },
		)
		const value = data?.value
		if (!value || typeof value['name'] !== 'string') return undefined
		const description = value['description']
		return {
			name: value['name'],
			...(typeof description === 'string' ? { description } : {}),
		}
	} catch (err) {
		// No name yet. Anything else is a real failure and stays one.
		if (err instanceof XrpcError && /RecordNotFound|NotFound/i.test(err.body)) return undefined
		throw err
	}
}

export async function writeVaultInfo(
	agent: AuthedHandler,
	did: string,
	space: string,
	info: VaultInfo,
	nowIso: string,
): Promise<void> {
	const rpc = new Xrpc(agent)
	await rpc.post('com.atproto.space.putRecord', {
		space,
		repo: did,
		collection: NSID_INFO,
		rkey: INFO_RKEY,
		record: {
			$type: NSID_INFO,
			name: info.name,
			...(info.description ? { description: info.description } : {}),
			updatedAt: nowIso,
		},
	})
}

/**
 * Who can read a space.
 *
 * A `member-list` space authorises exactly the DIDs on this list, so adding
 * someone is the whole of sharing on the owner's side. What they can then *do*
 * with it is a separate question their own client has to answer.
 */
export async function listMembers(agent: AuthedHandler, space: string): Promise<string[]> {
	const rpc = new Xrpc(agent)
	return paginate<string>(async (cursor) => {
		const data = await rpc.get<{ cursor?: string; members: { did: string }[] }>(
			'com.atproto.simplespace.listMembers',
			{ space, limit: 500, cursor },
		)
		return { cursor: data.cursor, items: (data.members ?? []).map((m) => m.did) }
	})
}

export async function addMember(agent: AuthedHandler, space: string, did: string): Promise<void> {
	await new Xrpc(agent).post('com.atproto.simplespace.addMember', { space, did })
}

export async function removeMember(agent: AuthedHandler, space: string, did: string): Promise<void> {
	await new Xrpc(agent).post('com.atproto.simplespace.removeMember', { space, did })
}
