// Modified by Michael Pusateri for the cruftbox fork, 2026. See CHANGES-FORK.md.
import type { SpaceBackend, WriteOp } from '../backend/types'
import { blobCid } from '../model/cid'
import { EAGER_BLOB_LIMIT, type DocumentRecord } from '../model/document'
import { isTextDocument, mimeType } from '../model/media'
import { NSID_DOCUMENT } from '../model/nsids'
import { parentPath, type VaultPort } from '../platform/vault'
import type { Action } from './actions'
import { DocIndex } from './doc-index'
import { reconcile, type LocalFile, type ReconcileCtx, type RemoteView } from './reconcile'
import { emptyState, TOMBSTONE_GRACE_MS, type DocState, type StateStore, type SyncState } from './state'

export interface EngineOptions {
  device: string
  now?: () => Date
  onNotice?: (severity: 'info' | 'warn', message: string) => void
  /** Where sync state is written after every operation. */
  store?: StateStore
  /**
   * Which paths are synced at all (cruftbox fork; see CHANGES-FORK.md). A path
   * it rejects is invisible in both directions: never listed, never pushed,
   * never written locally. Omitted means every path, which is upstream's
   * behaviour.
   */
  syncable?: (path: string) => boolean
}

/** A document known to exist remotely that we chose not to download. */
export interface DeferredDoc {
  rkey: string
  path: string
  size: number
}

/**
 * Drives reconciliation between the working copy and the Space.
 *
 * Both sides are authoritative between syncs — Obsidian gives us no way to make
 * a local edit provisional — so this is a reconciler, not a one-way replicator.
 */
export class SyncEngine {
  private readonly docs: DocIndex
  private cursor: string | null
  private tombstones: SyncState['tombstones']

  constructor(
    private readonly vault: VaultPort,
    private readonly backend: SpaceBackend,
    private readonly opts: EngineOptions,
    state: SyncState = emptyState(),
  ) {
    this.docs = new DocIndex(state.docs)
    this.cursor = state.cursor
    this.tombstones = state.tombstones
  }

  /**
   * Cheap counters, for showing what the engine is holding.
   *
   * Deliberately not `snapshot()`: that copies every document including its
   * merge base, which on a large vault is the whole vault, and a status panel
   * should not cost that to draw.
   */
  stats(): { tracked: number; deferred: number; cursor: string | null } {
    return { tracked: this.docs.size, deferred: this.docs.deferred().length, cursor: this.cursor }
  }

  /** Everything worth keeping between sessions, in its persisted shape. */
  snapshot(): SyncState {
    return { cursor: this.cursor, docs: this.docs.toJSON(), tombstones: { ...this.tombstones } }
  }

  private ctx(): ReconcileCtx {
    return {
      canWrite: this.backend.canWrite,
      device: this.opts.device,
      now: (this.opts.now?.() ?? new Date()).toISOString(),
    }
  }

  /**
   * Everything that touches sync state runs one at a time.
   *
   * Reconciliation reads the world, decides, then writes — so two runs
   * overlapping both observe "this file is untracked" and both publish it,
   * producing two records for one document. A poll firing while a
   * connect-triggered sync is still in flight is enough to do it.
   */
  private chain: Promise<unknown> = Promise.resolve()

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = async () => {
      try {
        return await work()
      } finally {
        // Writes accumulated during the operation go out together, and the state
        // they produced is saved before anyone can observe it.
        await this.flushWrites()
        await this.persist()
      }
    }
    const next = this.chain.then(run, run)
    // Swallow rejection on the chain itself so one failure cannot wedge every
    // later operation, while still surfacing it to the caller.
    this.chain = next.then(() => undefined, () => undefined)
    return next
  }

  /**
   * Save through the store, if there is one.
   *
   * Deliberately cannot throw: it runs in a `finally`, where throwing would
   * replace whatever error the operation was already reporting. A failure here
   * means the next session re-derives from the Space, which is survivable — but
   * it is not silent.
   */
  private async persist(): Promise<void> {
    if (!this.opts.store) return
    try {
      await this.opts.store.save(this.snapshot())
    } catch (err) {
      console.error('[atvault] could not save sync state', err)
      this.opts.onNotice?.('warn', 'atvault could not save its sync state. The next sync will take longer.')
    }
  }

  /**
   * Pull remote changes and apply them, resolving against local edits.
   *
   * Reports whether anything actually moved, which is what lets a caller poll
   * quickly while a vault is live and back off once it goes quiet.
   */
  pull(): Promise<boolean> {
    return this.serialize(() => this.pullLocked())
  }

  /** Enumerate both sides completely. Used on first run and after a reset. */
  fullSync(): Promise<void> {
    return this.serialize(() => this.fullSyncLocked())
  }

  /**
   * Flush local edits for the given paths.
   *
   * Deliberately cannot delete anything. A path being absent here means the file
   * moved, or the flush raced a rename — never that the user deleted it. Only
   * `observeDelete` carries that authority.
   */
  pushPaths(paths: string[]): Promise<void> {
    return this.serialize(() => this.pushPathsLocked(paths, true))
  }

  /**
   * Reconcile every file on disk against what we last agreed with the Space.
   *
   * For changes nobody told us about: a note edited in another app, or on
   * another device's synced folder, while Obsidian was closed. No vault event
   * ever fires for those, so without this they would sit unpublished until the
   * file was touched again.
   *
   * Cheap, because it trusts the stat cache: a file whose mtime and size are
   * where we left them is not read. Like `pushPaths`, it cannot delete anything
   * — a file that is simply absent is not evidence of a deletion.
   */
  scanLocal(): Promise<void> {
    return this.serialize(async () => this.pushPathsLocked(await this.vault.list(), false))
  }

  /** Record that we watched a file be deleted, which is the only evidence we accept. */
  observeDelete(path: string): Promise<void> {
    return this.serialize(async () => {
      const rkey = this.docs.rkeyForPath(path)
      if (!rkey) return
      await this.reconcileOne({ rkey, observedDelete: true })
    })
  }

  /**
   * Record that a folder was deleted, which means every document under it was.
   *
   * A folder is not a record, so there is nothing to delete for the folder
   * itself. Obsidian reports the folder going, and the documents inside it have
   * to be found by prefix: without this the other device keeps every one of
   * them, which looks exactly like deleting a folder not working.
   */
  observeFolderDelete(folder: string): Promise<void> {
    return this.serialize(async () => {
      const prefix = folder.endsWith('/') ? folder : `${folder}/`
      // Snapshotted, because reconciling a delete removes entries as we go.
      const inside = this.docs.all().filter((d) => d.path.startsWith(prefix))
      for (const doc of inside) {
        await this.reconcileOne({ rkey: doc.rkey, observedDelete: true })
      }
    })
  }

  /**
   * Record a rename. Obsidian reports these as first-class events, which is
   * what lets a move stay a one-field update on the same record instead of
   * decomposing into a delete and a create that severs the document's identity
   * and every link pointing at it.
   */
  observeRename(from: string, to: string): Promise<void> {
    return this.serialize(async () => {
      const rkey = this.docs.rkeyForPath(from)
      if (!rkey) return this.pushPathsLocked([to], true)
      // Renamed to a path that does not sync: from the Space's point of view
      // the document was deleted, and we watched it happen. Without the
      // observed delete, the reconciler would restore the old path instead.
      if (!this.syncs(to)) return this.reconcileOne({ rkey, observedDelete: true })
      await this.reconcileOne({ rkey, localPath: to, dirty: true })
    })
  }

  /** Whether a path is synced at all; see `EngineOptions.syncable`. */
  private syncs(path: string): boolean {
    return this.opts.syncable?.(path) ?? true
  }

  private async pullLocked(): Promise<boolean> {
    this.forgetRemote()
    const result = await this.backend.pull(this.cursor)
    if (result.reset) {
      // Cursor too old or the host lost its log. Re-derive from full state
      // rather than guessing — never infer deletions from a reset.
      //
      // The cursor recorded here is the revision as it was *before* this
      // operation's own writes, which flush after we return. So publishing
      // anything leaves the cursor one revision behind, and the next poll
      // re-derives once before catching up.
      //
      // That is deliberate. Adopting the revision our own commit produced would
      // be adopting a revision that may also contain a write from another device
      // that landed between our read and our commit — and we would then never
      // look at it again. Spaces have no compare-and-swap to rule that out. One
      // extra re-derivation is the price of never skipping someone else's edit,
      // and re-derivation is cheap by design: a metadata listing, and a stat per
      // file rather than a read.
      this.cursor = null
      await this.fullSyncLocked()
      this.cursor = result.cursor
      return true
    }

    for (const doc of result.changed) {
      const remote = this.view(doc.rkey, doc.cid, doc.record)
      await this.reconcileOne({ rkey: doc.rkey, remote, remoteKnown: true })
    }
    for (const rkey of result.deleted) {
      await this.reconcileOne({ rkey, remoteKnown: true })
    }
    this.cursor = result.cursor
    return result.changed.length > 0 || result.deleted.length > 0
  }

  private async fullSyncLocked(): Promise<void> {
    this.forgetRemote()
    const seen = new Set<string>()
    const claimedPaths = new Set<string>()

    for await (const remote of this.enumerate()) {
      // A remote document at a path that does not sync counts as absent. If we
      // were tracking it, the loop below then handles it as a remote delete.
      if (!this.syncs(remote.path)) continue
      seen.add(remote.rkey)
      claimedPaths.add(remote.path)
      const known = this.docs.byRkey(remote.rkey)
      if (known) claimedPaths.add(known.path)
      await this.reconcileOne({ rkey: remote.rkey, remote, remoteKnown: true })
    }

    // Tracked documents the remote no longer has.
    for (const rkey of this.docs.rkeys()) {
      if (!seen.has(rkey)) {
        claimedPaths.add(this.docs.byRkey(rkey)!.path)
        await this.reconcileOne({ rkey, remoteKnown: true })
      }
    }

    // Anything left on disk is a document the Space has never seen. Untracked
    // files pair by path, since they have no rkey yet.
    for (const path of await this.vault.list()) {
      if (claimedPaths.has(path) || !this.syncs(path)) continue
      await this.apply(reconcile(
        { local: await this.localFile(path), binary: !isTextDocument(path) },
        this.ctx(),
      ))
    }
  }

  /**
   * `dirty` says whether something told us these files changed. When it did, the
   * stat cache is not evidence — the whole premise is that they changed, and an
   * editor rewriting the same number of bytes within one millisecond would
   * otherwise slip past. When we are scanning speculatively, it is.
   */
  private async pushPathsLocked(paths: string[], dirty: boolean): Promise<void> {
    this.forgetRemote()
    for (const path of paths) {
      if (!this.syncs(path)) continue
      if (!(await this.vault.exists(path))) continue
      const rkey = this.docs.rkeyForPath(path)
      if (!rkey) {
        await this.apply(reconcile(
          { local: await this.localFile(path), binary: !isTextDocument(path) },
          this.ctx(),
        ))
        continue
      }
      await this.reconcileOne({ rkey, localPath: path, dirty })
    }
  }

  /**
   * Walk every remote document, downloading as little as possible.
   *
   * When the backend can list metadata, a document whose CID still matches what
   * we hold needs no fetch at all: we already have its content, and the CID
   * says so. Only what actually moved is downloaded. Backends without a
   * metadata listing fall back to fetching everything.
   */
  private async *enumerate(): AsyncGenerator<RemoteView> {
    if (!this.backend.listMeta) {
      for (const doc of await this.backend.list()) {
        yield this.view(doc.rkey, doc.cid, doc.record)
      }
      return
    }

    for (const meta of await this.backend.listMeta()) {
      const known = this.docs.byRkey(meta.rkey)
      if (known && known.baseCid === meta.cid) {
        // Unchanged: reconstruct the remote view from what we already hold.
        yield {
          rkey: meta.rkey,
          cid: meta.cid,
          path: known.path,
          content: known.baseContent,
          size: known.size,
        }
        continue
      }
      const doc = await this.backend.getRecord(meta.rkey)
      if (doc) yield this.view(doc.rkey, doc.cid, doc.record)
    }
  }

  /** Large attachments wait until something actually wants them. */
  private shouldDefer(remote: RemoteView): boolean {
    if (isTextDocument(remote.path)) return false
    return (remote.size ?? 0) > EAGER_BLOB_LIMIT
  }

  /** Documents known to exist remotely that are not on disk. */
  deferred(): DeferredDoc[] {
    return this.docs.deferred().map((d) => ({ rkey: d.rkey, path: d.path, size: d.size ?? 0 }))
  }

  /**
   * Download deferred attachments and write them to disk.
   *
   * Paths that are not deferred are skipped rather than refetched, so a caller
   * may pass anything it likes — the paths a note embeds, or every deferred path
   * there is.
   */
  materialize(paths: readonly string[]): Promise<void> {
    return this.serialize(async () => {
      // Matched against what is actually on the shelf rather than against the
      // path index: a deferred document is not on disk, so another document may
      // legitimately be holding its path.
      const shelf = new Map(this.docs.deferred().map((d) => [d.path, d]))
      for (const path of paths) {
        const entry = shelf.get(path)
        if (!entry || !this.docs.byRkey(entry.rkey)?.deferred) continue
        // For a blob-backed document, the content we carry *is* the blob's CID.
        const bytes = await this.backend.getBlob(entry.baseContent)
        await this.vault.writeBinary(entry.path, bytes)
        this.docs.amend(entry.rkey, { deferred: undefined })
      }
    })
  }

  private remoteCache: Map<string, RemoteView> | null = null
  private metaCache: Map<string, string> | null = null

  /**
   * The remote view of one document, for the paths where the caller has no idea
   * what the Space currently holds.
   *
   * Same bargain as `enumerate`: when the backend can list metadata, flushing a
   * handful of edited notes costs one metadata listing and a fetch for each
   * document whose CID actually moved — not a download of every record in the
   * vault, which is what asking for a full listing here used to mean.
   */
  private async remoteFor(rkey: string): Promise<RemoteView | undefined> {
    if (!this.backend.listMeta) {
      if (!this.remoteCache) {
        this.remoteCache = new Map()
        for (const d of await this.backend.list()) {
          this.remoteCache.set(d.rkey, this.view(d.rkey, d.cid, d.record))
        }
      }
      return this.remoteCache.get(rkey)
    }

    if (!this.metaCache) {
      this.metaCache = new Map((await this.backend.listMeta()).map((m) => [m.rkey, m.cid]))
    }
    const cid = this.metaCache.get(rkey)
    if (cid === undefined) return undefined

    const known = this.docs.byRkey(rkey)
    if (known && known.baseCid === cid) {
      return { rkey, cid, path: known.path, content: known.baseContent, size: known.size }
    }
    const doc = await this.backend.getRecord(rkey)
    return doc ? this.view(doc.rkey, doc.cid, doc.record) : undefined
  }

  private forgetRemote(): void {
    this.remoteCache = null
    this.metaCache = null
  }

  private view(rkey: string, cid: string, record: DocumentRecord): RemoteView {
    // For a blob-backed document the CID *is* the content, as far as deciding
    // what changed goes — and it costs no download to compare.
    if (record.contentBlob) {
      return {
        rkey,
        cid,
        path: record.path,
        content: record.contentBlob.ref.$link,
        size: record.contentBlob.size,
      }
    }
    return { rkey, cid, path: record.path, content: record.content ?? '' }
  }

  /**
   * How a local file is identified: its text, or its blob CID.
   *
   * When we are scanning rather than responding to an edit, a file whose mtime
   * and size still match what they were the last time we agreed with the Space
   * needs no read at all — and for an attachment, no hash of several megabytes
   * either. That is the difference between a re-derivation that walks the vault
   * and one that stats it.
   */
  private async localFile(path: string, base?: DocState, trustStat = true): Promise<LocalFile> {
    const stat = base ? await this.vault.stat(path) : undefined
    if (trustStat && base?.localStat && stat && base.localStat.mtime === stat.mtime && base.localStat.size === stat.size) {
      return { path, content: base.baseContent }
    }

    const content = isTextDocument(path)
      ? await this.vault.read(path)
      : await blobCid(await this.vault.readBinary(path))

    // Remember the stat only when the read agreed with what we hold, so the
    // cache can never claim a file is unchanged without having once compared it.
    if (base && stat && content === base.baseContent) this.docs.amend(base.rkey, { localStat: stat })
    return { path, content }
  }

  private async reconcileOne(args: {
    rkey: string
    remote?: RemoteView
    /** True when the caller's view of the remote is authoritative, so an absent
     *  `remote` means the document is genuinely gone rather than unfetched. */
    remoteKnown?: boolean
    observedDelete?: boolean
    /** Where the file lives right now, when that differs from the tracked path
     *  — i.e. the user just renamed it. */
    localPath?: string
    /** Obsidian told us this file changed, so the stat cache is not evidence. */
    dirty?: boolean
  }): Promise<void> {
    const base = this.docs.byRkey(args.rkey)
    let remote = args.remote
    if (remote === undefined && args.remoteKnown !== true) {
      const doc = await this.remoteFor(args.rkey)
      if (doc) remote = doc
    }
    // Never write a path that does not sync, whoever put it in the Space.
    if (remote && !this.syncs(remote.path)) remote = undefined

    const path = args.localPath ?? base?.path ?? remote?.path
    const present = path !== undefined && (await this.vault.exists(path))

    if (remote && !present && this.shouldDefer(remote)) {
      // Known, addressable, deliberately not downloaded. Nothing about its
      // absence is evidence of anything.
      this.docs.track({
        rkey: remote.rkey,
        path: remote.path,
        baseCid: remote.cid,
        baseContent: remote.content,
        deferred: true,
        size: remote.size,
      })
      return
    }

    let local: LocalFile | undefined
    if (path && present) local = await this.localFile(path, base, args.dirty !== true)

    await this.apply(reconcile(
      {
        base,
        local,
        remote,
        localDeleteObserved: args.observedDelete === true,
        binary: path ? !isTextDocument(path) : false,
      },
      this.ctx(),
    ))
  }

  /**
   * Writes staged during the current operation.
   *
   * Reconciliation happens one document at a time, but committing one document
   * at a time would mean a commit per note — publishing a four-thousand-note
   * vault as four thousand signed commits, straight into a rate limit. Each
   * commit is also a repo revision, so it makes every other client re-sync.
   */
  private pending: { op: WriteOp; path: string; content: string }[] = []

  /** Ceiling on writes per commit. */
  private static readonly BATCH = 100

  private async apply(actions: Action[]): Promise<void> {
    const writes = this.pending

    for (const a of actions) {
      switch (a.kind) {
        case 'write-local': {
          if (a.fromPath && a.fromPath !== a.path) await this.vault.move(a.fromPath, a.path)
          if (a.binary) {
            // `content` is the blob's CID; the bytes still have to be fetched.
            const bytes = await this.backend.getBlob(a.content)
            await this.vault.writeBinary(a.path, bytes)
          } else {
            await this.vault.write(a.path, a.content)
          }
          const rkey = this.docs.rkeyForPath(a.fromPath ?? a.path)
          if (rkey) {
            // We just wrote this content, so the file's stat describes it.
            this.docs.amend(rkey, { path: a.path, baseContent: a.content, localStat: await this.vault.stat(a.path) })
          }
          break
        }
        case 'delete-local': {
          await this.vault.delete(a.path)
          // The folder it was in may now be empty, and an empty folder left
          // behind reads as a delete that did not arrive.
          const folder = parentPath(a.path)
          if (folder) await this.vault.deleteFolderIfEmpty(folder)
          break
        }
        case 'adopt':
          this.docs.track({ rkey: a.rkey, path: a.path, baseCid: a.cid, baseContent: a.content })
          break
        case 'forget':
          this.docs.forget(a.rkey)
          break
        case 'mark-forked':
          this.docs.amend(a.rkey, { forked: true })
          break
        case 'notice':
          this.opts.onNotice?.(a.severity, a.message)
          break
        case 'push-create':
          writes.push({ op: { op: 'create', rkey: a.rkey, record: await this.record(a.path, a.content, a.binary === true) }, path: a.path, content: a.content })
          break
        case 'push-update':
          writes.push({ op: { op: 'update', rkey: a.rkey, record: await this.record(a.path, a.content, a.binary === true), swapCid: a.swapCid }, path: a.path, content: a.content })
          break
        case 'push-delete':
          writes.push({ op: { op: 'delete', rkey: a.rkey, swapCid: a.swapCid }, path: a.path, content: '' })
          break
      }
    }

    // Provisional tracking, so a later document in the same run can still find
    // this one by path before the batch has been committed.
    for (const w of writes) {
      if (w.op.op === 'delete') this.docs.forget(w.op.rkey)
      else if (!this.docs.has(w.op.rkey)) {
        this.docs.track({ rkey: w.op.rkey, path: w.path, baseCid: '', baseContent: w.content })
      } else {
        this.docs.amend(w.op.rkey, { path: w.path, baseContent: w.content })
      }
    }
  }

  /** Commit everything staged, in batches. */
  private async flushWrites(): Promise<void> {
    if (this.pending.length === 0) return
    if (!this.backend.canWrite) { this.pending = []; return }

    const staged = this.pending
    this.pending = []
    for (let i = 0; i < staged.length; i += SyncEngine.BATCH) {
      await this.commit(staged.slice(i, i + SyncEngine.BATCH))
    }
  }

  private async commit(writes: { op: WriteOp; path: string; content: string }[]): Promise<void> {
    const results = await this.backend.applyWrites(writes.map((w) => w.op))
    this.forgetRemote()
    const now = (this.opts.now?.() ?? new Date()).getTime()

    results.forEach((r, i) => {
      const w = writes[i]!
      if (!r.ok) {
        if (r.reason === 'cas-mismatch') {
          // Someone else moved first. Drop the base CID so the next pull treats
          // this as a genuine divergence and merges rather than overwrites.
          this.docs.amend(r.rkey, { baseCid: '' })
        }
        return
      }
      if (w.op.op === 'delete') {
        this.tombstones[r.rkey] = { deletedAt: now, path: w.path }
        this.docs.forget(r.rkey)
      } else {
        this.docs.track({ rkey: r.rkey, path: w.path, baseCid: r.cid, baseContent: w.content })
      }
    })

    for (const [rkey, t] of Object.entries(this.tombstones)) {
      if (now - t.deletedAt > TOMBSTONE_GRACE_MS) delete this.tombstones[rkey]
    }
  }

  private async record(path: string, content: string, binary: boolean): Promise<DocumentRecord> {
    const iso = (this.opts.now?.() ?? new Date()).toISOString()
    const rec: DocumentRecord = {
      $type: NSID_DOCUMENT,
      path,
      contentType: binary ? mimeType(path) : 'text/markdown',
      createdAt: iso,
      updatedAt: iso,
    }

    if (binary) {
      const bytes = await this.vault.readBinary(path)
      rec.contentBlob = await this.backend.putBlob(bytes, rec.contentType)

      // An attachment is recognised as unchanged by comparing the blob's CID
      // against one computed locally. If a host addressed blobs differently,
      // every image would look permanently modified and re-upload forever — so
      // say so once rather than looping in silence.
      if (rec.contentBlob.ref.$link !== content) {
        this.opts.onNotice?.('warn', `"${path}" was stored with an unexpected blob address; attachments may re-upload repeatedly.`)
      }
      return rec
    }

    // Everything text goes inline for now. TODO: spill past INLINE_LIMIT into a
    // blob — the schema already carries `contentBlob`, so that day is a code
    // change rather than a migration.
    rec.content = content
    return rec
  }
}
