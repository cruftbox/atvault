/**
 * What the plugin remembers about a document between sessions.
 *
 * `baseContent` is the expensive-looking field and the important one: it is the
 * common ancestor every three-way merge needs. Storing only a CID would make
 * every concurrent edit an unresolvable conflict.
 */
export interface DocState {
  rkey: string
  /** Path as of the last successful sync. Divergence from the on-disk path is
   *  how a local rename is detected. */
  path: string
  baseCid: string
  baseContent: string
  /**
   * Set when the user edited a file in a space they cannot write to. The file
   * stops tracking the remote and belongs to them now; we never revert typing.
   */
  forked?: boolean
  /**
   * A large attachment we know about but have not downloaded.
   *
   * Its absence from disk is intentional, so none of the usual reasoning about
   * missing files applies to it — it is neither a deletion to propagate nor a
   * file to restore.
   */
  deferred?: boolean
  /** Blob size in bytes, for deciding whether to defer and for showing why. */
  size?: number
  /**
   * The file's modification time and size when we last confirmed that what is on
   * disk matches `baseContent`.
   *
   * Purely an optimisation, and a conservative one: it is recorded only after a
   * read that agreed with `baseContent`, so it never asserts anything about
   * content we have not actually compared. A scan that finds both unchanged can
   * skip reading the file — which is what stops a full re-derivation from
   * reading and hashing every file in the vault.
   *
   * Never trusted for a file Obsidian has told us changed. There the whole point
   * is that it changed, and an editor that rewrites the same number of bytes
   * inside one millisecond would otherwise slip through.
   */
  localStat?: { mtime: number; size: number }
}

export interface SyncState {
  cursor: string | null
  docs: Record<string, DocState>
  /**
   * rkeys we published a delete for, and when.
   *
   * Recorded and pruned after the grace period, and read by nothing: this buys
   * no recovery today. Restoring would need the content, which a tombstone does
   * not keep, and the record is gone from the Space by the time one is written.
   * Either give it a purpose or delete it.
   */
  tombstones: Record<string, { deletedAt: number; path: string }>
}

export const TOMBSTONE_GRACE_MS = 30 * 24 * 60 * 60 * 1000

export function emptyState(): SyncState {
  return { cursor: null, docs: {}, tombstones: {} }
}

/**
 * Where sync state is kept between sessions.
 *
 * The engine saves through this itself, after every operation. It used to be the
 * caller's job — seven call sites each remembering to persist afterwards — and
 * the failure mode was silent: miss one, lose the merge base for a document, and
 * the next sync reads an ordinary edit as a divergence and forks the note.
 */
export interface StateStore {
  save(state: SyncState): Promise<void>
}
