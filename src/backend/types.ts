import type { BlobRef, DocumentRecord, RemoteDoc } from '../model/document'

export type WriteOp =
  | { op: 'create'; rkey: string; record: DocumentRecord }
  /** `swapCid` is the CID we believe is current. The server rejects the write
   *  if it isn't — this is optimistic concurrency, and it is the whole reason
   *  two devices can't silently clobber each other. */
  | { op: 'update'; rkey: string; record: DocumentRecord; swapCid: string | null }
  | { op: 'delete'; rkey: string; swapCid: string | null }

export type WriteResult =
  | { rkey: string; ok: true; cid: string }
  | { rkey: string; ok: false; reason: 'cas-mismatch' | 'not-found' | 'rate-limited' | 'error'; message?: string }

export interface PullResult {
  cursor: string
  changed: RemoteDoc[]
  /** rkeys removed remotely. */
  deleted: string[]
  /**
   * The cursor was too old (or the backend lost its log) and the caller must
   * discard local sync state and re-enumerate. During an alpha whose PDS is
   * scheduled for deletion, this is not a rare path — build it early.
   */
  reset?: boolean
}

/**
 * The seam between "how notes are stored" and "what atproto currently offers".
 *
 * Two implementations are planned: one over plain public repo records, which
 * works on any PDS today and is world-readable, and one over Spaces, which is
 * alpha and gated. Everything above this line is identical for both.
 */
/** Just enough to tell whether a document changed. */
export interface DocMeta {
  rkey: string
  cid: string
}

export interface SpaceBackend {
  readonly canWrite: boolean

  list(): Promise<RemoteDoc[]>

  /**
   * Metadata-only listing, when the backend can produce one.
   *
   * Re-deriving state means enumerating every document, but it does not mean
   * downloading every document: a CID is enough to tell what actually changed.
   * Backends that cannot do this omit it and pay for the full listing.
   */
  listMeta?(): Promise<DocMeta[]>

  /** Fetch one document's value, for the ones the metadata says have moved. */
  getRecord(rkey: string): Promise<RemoteDoc | undefined>
  pull(cursor: string | null): Promise<PullResult>
  applyWrites(ops: WriteOp[]): Promise<WriteResult[]>

  putBlob(data: Uint8Array, mimeType: string): Promise<BlobRef>

  /**
   * Fetch a blob's bytes by CID.
   *
   * A CID, not a `BlobRef`: the reconciler carries a blob-backed document's
   * identity as the CID string and nothing else, so asking for a whole ref meant
   * the engine had to invent a mime type and a size to satisfy the interface.
   * `putBlob` still returns a real ref — that one goes into a record, where
   * every field is read.
   */
  getBlob(cid: string): Promise<Uint8Array>
}
