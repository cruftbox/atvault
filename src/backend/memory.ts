import { blobCid } from '../model/cid'
import type { BlobRef, DocumentRecord, RemoteDoc } from '../model/document'
import type { DocMeta, PullResult, SpaceBackend, WriteOp, WriteResult } from './types'

interface Entry { cid: string; record: DocumentRecord }
type LogEntry = { seq: number; rkey: string; kind: 'put' | 'del' }

/**
 * In-memory backend used by the tests. It enforces the same CAS rules as a real
 * PDS, which is the point: the reconciler can be exercised against concurrent
 * writers with no network and no alpha invite code.
 */
export class MemoryBackend implements SpaceBackend {
  readonly canWrite = true

  private docs = new Map<string, Entry>()
  private blobs = new Map<string, Uint8Array>()
  private log: LogEntry[] = []
  private seq = 0
  private cidCounter = 0

  /** Call counts, so tests can assert on sync cost rather than guess at it. */
  calls = { list: 0, listMeta: 0, getRecord: 0, pull: 0, applyWrites: 0, getBlob: 0, putBlob: 0 }

  resetCalls(): void {
    this.calls = { list: 0, listMeta: 0, getRecord: 0, pull: 0, applyWrites: 0, getBlob: 0, putBlob: 0 }
  }

  /** Set to drop log history, forcing callers down the reset path. */
  forgetLogBefore = 0

  private nextCid(): string {
    return `bafy${(++this.cidCounter).toString().padStart(8, '0')}`
  }

  /** Synchronous view, for assertions in tests. */
  listSync(): RemoteDoc[] {
    return [...this.docs].map(([rkey, e]) => ({ rkey, cid: e.cid, record: e.record }))
  }

  async list(): Promise<RemoteDoc[]> {
    this.calls.list++
    return [...this.docs].map(([rkey, e]) => ({ rkey, cid: e.cid, record: e.record }))
  }

  async listMeta(): Promise<DocMeta[]> {
    this.calls.listMeta++
    return [...this.docs].map(([rkey, e]) => ({ rkey, cid: e.cid }))
  }

  async getRecord(rkey: string): Promise<RemoteDoc | undefined> {
    this.calls.getRecord++
    const e = this.docs.get(rkey)
    return e ? { rkey, cid: e.cid, record: e.record } : undefined
  }

  async pull(cursor: string | null): Promise<PullResult> {
    this.calls.pull++
    const from = cursor === null ? 0 : Number(cursor)
    if (cursor !== null && from < this.forgetLogBefore) {
      return { cursor: String(this.seq), changed: await this.list(), deleted: [], reset: true }
    }

    const seen = new Set<string>()
    const changed: RemoteDoc[] = []
    const deleted: string[] = []
    // Walk backwards so each rkey collapses to its latest state.
    for (let i = this.log.length - 1; i >= 0; i--) {
      const e = this.log[i]!
      if (e.seq <= from || seen.has(e.rkey)) continue
      seen.add(e.rkey)
      const doc = this.docs.get(e.rkey)
      if (doc) changed.push({ rkey: e.rkey, cid: doc.cid, record: doc.record })
      else deleted.push(e.rkey)
    }
    return { cursor: String(this.seq), changed, deleted }
  }

  async applyWrites(ops: WriteOp[]): Promise<WriteResult[]> {
    this.calls.applyWrites++
    const results: WriteResult[] = []
    for (const op of ops) {
      const cur = this.docs.get(op.rkey)
      if (op.op === 'create') {
        if (cur) { results.push({ rkey: op.rkey, ok: false, reason: 'cas-mismatch' }); continue }
        const cid = this.nextCid()
        this.docs.set(op.rkey, { cid, record: op.record })
        this.log.push({ seq: ++this.seq, rkey: op.rkey, kind: 'put' })
        results.push({ rkey: op.rkey, ok: true, cid })
      } else if (op.op === 'update') {
        if (!cur) { results.push({ rkey: op.rkey, ok: false, reason: 'not-found' }); continue }
        if (op.swapCid !== null && cur.cid !== op.swapCid) {
          results.push({ rkey: op.rkey, ok: false, reason: 'cas-mismatch' }); continue
        }
        const cid = this.nextCid()
        this.docs.set(op.rkey, { cid, record: op.record })
        this.log.push({ seq: ++this.seq, rkey: op.rkey, kind: 'put' })
        results.push({ rkey: op.rkey, ok: true, cid })
      } else {
        if (!cur) { results.push({ rkey: op.rkey, ok: false, reason: 'not-found' }); continue }
        if (op.swapCid !== null && cur.cid !== op.swapCid) {
          results.push({ rkey: op.rkey, ok: false, reason: 'cas-mismatch' }); continue
        }
        this.docs.delete(op.rkey)
        this.log.push({ seq: ++this.seq, rkey: op.rkey, kind: 'del' })
        results.push({ rkey: op.rkey, ok: true, cid: '' })
      }
    }
    return results
  }

  async putBlob(data: Uint8Array, mimeType: string): Promise<BlobRef> {
    this.calls.putBlob++
    // Content-addressed, as a real host is: uploading the same bytes twice
    // yields the same reference, which is what lets an unchanged attachment be
    // recognised without downloading it.
    const link = await blobCid(data)
    this.blobs.set(link, data)
    return { $type: 'blob', ref: { $link: link }, mimeType, size: data.byteLength }
  }

  async getBlob(cid: string): Promise<Uint8Array> {
    this.calls.getBlob++
    const b = this.blobs.get(cid)
    if (!b) throw new Error(`no such blob: ${cid}`)
    return b
  }
}
