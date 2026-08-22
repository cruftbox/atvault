import type { DocState } from './state'

/**
 * Every document the plugin is tracking, keyed both ways.
 *
 * The engine needs two questions answered constantly: "what do we know about
 * this rkey" and "which document currently lives at this path". The second one
 * used to be a linear scan of every tracked document, run once per document —
 * quadratic on a vault of any size — and the agreement between the two keyings
 * was maintained by hand at nine separate mutation sites.
 *
 * Keeping both indexes here means the invariant has exactly one owner, and that
 * a rename is one call rather than a delete-and-reinsert someone can get wrong.
 *
 * Two documents can hold the same path for a moment — a conflict copy is written
 * before the document it forked from has moved out of the way — so a path maps to
 * the rkeys claiming it, in the order they claimed it. The first claimant wins,
 * which is the behaviour the engine has always had.
 */
export class DocIndex {
  private readonly docs = new Map<string, DocState>()
  private readonly claims = new Map<string, string[]>()

  constructor(docs: Record<string, DocState> = {}) {
    for (const doc of Object.values(docs)) this.track(doc)
  }

  byRkey(rkey: string): DocState | undefined {
    return this.docs.get(rkey)
  }

  /** The document living at this path, if we are tracking one. */
  rkeyForPath(path: string): string | undefined {
    return this.claims.get(path)?.[0]
  }

  get size(): number {
    return this.docs.size
  }

  has(rkey: string): boolean {
    return this.docs.has(rkey)
  }

  all(): DocState[] {
    return [...this.docs.values()]
  }

  rkeys(): string[] {
    return [...this.docs.keys()]
  }

  /** Documents known to exist remotely that we chose not to download. */
  deferred(): DocState[] {
    return this.all().filter((d) => d.deferred)
  }

  /** Record a document wholesale, replacing whatever we held for that rkey. */
  track(doc: DocState): void {
    const previous = this.docs.get(doc.rkey)
    if (previous && previous.path === doc.path) {
      // Same path: leave the claim order alone. Re-claiming would move this
      // document to the back of the queue for its own path, so an update to the
      // first claimant would silently hand the path to the second.
      this.docs.set(doc.rkey, doc)
      return
    }
    this.release(doc.rkey)
    this.docs.set(doc.rkey, doc)
    this.claim(doc.path, doc.rkey)
  }

  /**
   * Change some fields of a tracked document, leaving the rest alone.
   *
   * A field set to `undefined` is removed rather than stored as undefined, which
   * is what makes "this attachment is no longer deferred" a single call.
   * Amending an rkey we do not hold is a no-op.
   */
  amend(rkey: string, patch: Partial<DocState>): void {
    const current = this.docs.get(rkey)
    if (!current) return
    const next: Record<string, unknown> = { ...current }
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete next[key]
      else next[key] = value
    }
    this.track(next as unknown as DocState)
  }

  forget(rkey: string): void {
    this.release(rkey)
    this.docs.delete(rkey)
  }

  /** The persisted shape, unchanged from when this was a plain record. */
  toJSON(): Record<string, DocState> {
    return Object.fromEntries(this.docs)
  }

  private claim(path: string, rkey: string): void {
    const holders = this.claims.get(path)
    if (!holders) this.claims.set(path, [rkey])
    else if (!holders.includes(rkey)) holders.push(rkey)
  }

  private release(rkey: string): void {
    const previous = this.docs.get(rkey)
    if (!previous) return
    const holders = this.claims.get(previous.path)
    if (!holders) return
    const at = holders.indexOf(rkey)
    if (at !== -1) holders.splice(at, 1)
    if (holders.length === 0) this.claims.delete(previous.path)
  }
}
